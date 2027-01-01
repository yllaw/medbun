import assert from 'node:assert/strict';
import { assertObject, entries, ok, resourceId, syntheticSecret, token } from './api.ts';

async function createBot(projectId: string, name: string, code: string) {
  return resourceId(await ok(await token(), `/admin/projects/${projectId}/bot`, { body: {
    name, runtimeVersion: 'vmcontext',
    executableCode: { contentType: 'application/javascript', title: 'index.js', data: Buffer.from(code).toString('base64') },
  } }));
}

export async function createProject() {
  const admin = await token();
  const project = await ok(admin, '/fhir/R4/Project/$init', { body: { resourceType: 'Parameters', parameter: [{ name: 'name', valueString: 'Synthetic Runtime Benchmark' }] } });
  assert.equal(project.resourceType, 'Project');
  const projectId = resourceId(project);
  await ok(admin, `/fhir/R4/Project/${projectId}`, { method: 'PUT', body: { ...project, features: ['bots', 'transaction-bundles'] } });
  const client = await ok(admin, `/admin/projects/${projectId}/client`, { body: { name: 'Synthetic benchmark client', secret: syntheticSecret } });
  const clientId = resourceId(client);
  const memberships = await ok(admin, `/fhir/R4/ProjectMembership?user=ClientApplication/${clientId}`);
  const matches = entries(memberships);
  assert.equal(matches.length, 1);
  const [match] = matches;
  assertObject(match);
  const membership = match.resource;
  assertObject(membership);
  await ok(admin, `/fhir/R4/ProjectMembership/${resourceId(membership)}`, { method: 'PUT', body: { ...membership, admin: true } });
  const accessToken = await token(clientId);

  // Upstream Bot initialization persists this trusted synthetic code as Binary resources.
  const code = 'exports.handler = async function () { const values = Array.from({ length: 100 }, (_, i) => i); return { ok: true, count: values.length, sum: values.reduce((a, b) => a + b, 0) }; };';
  const botId = await createBot(projectId, 'Synthetic compatibility bot', code);
  return { projectId, clientId, botId, accessToken };
}

const deliveryBot = `exports.handler = async function (medplum, event) {
  return medplum.createResource({
    resourceType: 'Task', status: 'completed', intent: 'order', identifier: event.input.identifier,
    description: 'Synthetic subscription compatibility check'
  });
};`;

const retryBot = `exports.handler = async function (medplum, event) {
  const [identifier] = event.input.identifier;
  const patient = 'Patient/' + event.input.id;
  const task = await medplum.searchOne('Task', { identifier: identifier.system + '|' + identifier.value });
  if (!task) {
    await medplum.createResource({
      resourceType: 'Task', status: 'in-progress', intent: 'order', identifier: [identifier], for: { reference: patient }
    });
    throw new Error('Synthetic first delivery failure');
  }
  if (task.status !== 'in-progress' || task.for.reference !== patient) throw new Error('Unexpected retry state');
  return medplum.updateResource({ ...task, status: 'completed' });
};`;

export async function subscribeBot(projectId: string, accessToken: string, criteria: string, code: string, extension?: object[]) {
  const botId = await createBot(projectId, 'Synthetic queue smoke', code);
  await ok(accessToken, '/fhir/R4/Subscription', { body: {
    resourceType: 'Subscription', status: 'active', reason: 'Synthetic runtime compatibility check', criteria,
    channel: { type: 'rest-hook', endpoint: `Bot/${botId}`, payload: 'application/fhir+json' }, extension,
  } });
}

export async function triggerSubscription(projectId: string, accessToken: string, marker: string, mode: 'once' | 'retry' = 'once') {
  await subscribeBot(projectId, accessToken, `Patient?identifier=https://example.test/worker|${marker}`,
    mode === 'retry' ? retryBot : deliveryBot,
    mode === 'retry' ? [{ url: 'https://medplum.com/fhir/StructureDefinition/subscription-max-attempts', valueInteger: 1 }] : undefined);
  const patient = await ok(accessToken, '/fhir/R4/Patient', { body: { resourceType: 'Patient', identifier: [{ system: 'https://example.test/worker', value: marker }], name: [{ text: 'Synthetic queue trigger' }] } });
  return resourceId(patient);
}

function singleTask(bundle: Record<string, unknown>) {
  if (typeof bundle.total === 'number') assert.ok(bundle.total <= 1, 'Subscription produced duplicate Tasks');
  const tasks = bundle.entry;
  if (!tasks || (Array.isArray(tasks) && !tasks.length)) return;
  assert.ok(Array.isArray(tasks));
  assert.equal(tasks.length, 1, 'Subscription produced duplicate Tasks');
  const [task] = tasks;
  assertObject(task);
  assertObject(task.resource);
  assert.equal(task.resource.resourceType, 'Task');
  return task.resource;
}

export function pendingTask(bundle: Record<string, unknown>, patientId: string) {
  const task = singleTask(bundle);
  if (!task) return;
  assert.partialDeepStrictEqual(task, { status: 'in-progress', for: { reference: `Patient/${patientId}` } });
  return resourceId(task);
}

export function completedTask(bundle: Record<string, unknown>) {
  const task = singleTask(bundle);
  if (!task || task.status === 'in-progress') return;
  assert.equal(task.status, 'completed');
  return resourceId(task);
}

export async function waitForTask(accessToken: string, marker: string, timeoutSeconds = 30, read = completedTask) {
  const deadline = performance.now() + timeoutSeconds * 1000;
  while (performance.now() < deadline) {
    const result = await ok(accessToken, `/fhir/R4/Task?identifier=https://example.test/worker|${marker}&_count=2`);
    const task = read(result);
    if (task) return task;
    await Bun.sleep(300);
  }
  throw new Error(`Subscription did not reach the expected Task state within ${timeoutSeconds} seconds`);
}

export function verifyRetryHistory(history: unknown, taskId: string, patientId: string) {
  const versions = entries(history);
  assert.equal(versions.length, 2, 'Expected one failed attempt and one successful retry');
  for (const [index, status] of ['completed', 'in-progress'].entries()) {
    assert.partialDeepStrictEqual(versions[index], {
      resource: { resourceType: 'Task', id: taskId, status, for: { reference: `Patient/${patientId}` } },
    });
  }
}
