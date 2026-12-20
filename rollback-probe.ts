import assert from 'node:assert/strict';
import { assertObject, baseUrl, observation, ok, request, resourceId, token } from './api.ts';
import { createProject, triggerSubscription, waitForTask } from './fixture.ts';
import { validateResponse } from './metrics.ts';

async function upload(access: string) {
  const content = crypto.randomUUID();
  const response = await fetch(baseUrl + '/fhir/R4/Binary', {
    method: 'POST', signal: AbortSignal.timeout(30_000), body: content,
    headers: { authorization: `Bearer ${access}`, 'content-type': 'application/octet-stream', accept: 'application/fhir+json' },
  });
  assert.equal(response.status, 201, 'Binary upload failed');
  return { id: resourceId(await response.json()), content };
}

async function download(access: string, file: { id: string; content: string }) {
  const response = await fetch(`${baseUrl}/fhir/R4/Binary/${file.id}`, {
    signal: AbortSignal.timeout(30_000), headers: { authorization: `Bearer ${access}`, accept: 'application/octet-stream' },
  });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), file.content, 'Stored binary content changed');
}

async function baseline() {
  const { projectId, clientId, botId, accessToken } = await createProject();
  const patient = await ok(accessToken, '/fhir/R4/Patient', { body: { resourceType: 'Patient', active: true } });
  return { projectId, clientId, botId, patientId: resourceId(patient), file: await upload(accessToken) };
}

type Baseline = Awaited<ReturnType<typeof baseline>>;

async function checkBaseline(original: Baseline) {
  const access = await token(original.clientId);
  const patient = await ok(access, '/fhir/R4/Patient/' + original.patientId);
  assert.equal(patient.active, true);
  assert.equal(resourceId(patient), original.patientId);
  await download(access, original.file);
  const bot = await request(access, `/fhir/R4/Bot/${original.botId}/$execute`, { body: {} });
  validateResponse(bot.status, bot.body, { kind: 'bot' });
  return access;
}

async function writeOnBun(original: Baseline, access: string) {
  const saved = await ok(access, '/fhir/R4/Observation', { body: observation(original.patientId, 42) });
  const file = await upload(access);
  const marker = crypto.randomUUID();
  const patientId = await triggerSubscription(original.projectId, access, marker);
  const taskId = await waitForTask(access, marker);
  return { observationId: resourceId(saved), file, marker, patientId, taskId };
}

async function rehearse(phase: string) {
  if (phase === 'baseline') return baseline();
  const original: Baseline = await Bun.file('/artifacts/baseline.json').json();
  const access = await checkBaseline(original);
  if (phase === 'switch') return writeOnBun(original, access);
  assert.equal(phase, 'rollback');
  const writes: Awaited<ReturnType<typeof writeOnBun>> = await Bun.file('/artifacts/switch.json').json();
  const saved = await ok(access, '/fhir/R4/Observation/' + writes.observationId);
  assert.equal(resourceId(saved), writes.observationId);
  assertObject(saved.subject);
  assert.equal(saved.subject.reference, 'Patient/' + original.patientId);
  assert.deepEqual(saved.valueQuantity, observation(original.patientId, 42).valueQuantity);
  await download(access, writes.file);
  const patient = await ok(access, '/fhir/R4/Patient/' + writes.patientId);
  assert.equal(resourceId(patient), writes.patientId);
  assert.deepEqual(patient.identifier, [{ system: 'https://example.test/worker', value: writes.marker }]);
  assert.equal(await waitForTask(access, writes.marker), writes.taskId);
  return { passed: true, observationId: writes.observationId, taskId: writes.taskId, botId: original.botId };
}

console.log(JSON.stringify(await rehearse(Bun.argv[2])));
