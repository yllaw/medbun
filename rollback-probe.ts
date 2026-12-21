import assert from 'node:assert/strict';
import { assertObject, observation, ok, request, resourceId, token } from './api.ts';
import { uploadBinary, verifyBinary } from './binary.ts';
import { createProject, triggerSubscription, waitForTask } from './fixture.ts';
import { validateResponse } from './metrics.ts';

async function baseline() {
  const { projectId, clientId, botId, accessToken } = await createProject();
  const patient = await ok(accessToken, '/fhir/R4/Patient', { body: { resourceType: 'Patient', active: true } });
  const original = { projectId, clientId, botId, patientId: resourceId(patient), file: await uploadBinary(accessToken) };
  await checkBaseline(original);
  return original;
}

type Baseline = Awaited<ReturnType<typeof baseline>>;

async function checkBaseline(original: Baseline) {
  const access = await token(original.clientId);
  const patient = await ok(access, '/fhir/R4/Patient/' + original.patientId);
  assert.equal(patient.active, true);
  assert.equal(resourceId(patient), original.patientId);
  await verifyBinary(access, original.file, 'br');
  await verifyBinary(access, original.file);
  const bot = await request(access, `/fhir/R4/Bot/${original.botId}/$execute`, { body: {} });
  validateResponse(bot.status, bot.body, { kind: 'bot' });
  return access;
}

async function writeOnBun(original: Baseline, access: string) {
  const endpoint = '/fhir/R4/Observation';
  const created = await ok(access, endpoint, { body: observation(original.patientId, 41) });
  const updated = { ...observation(original.patientId, 42), id: resourceId(created) };
  const validation = await ok(access, endpoint + '/$validate', { body: updated });
  assert.equal(validation.resourceType, 'OperationOutcome');
  assert.ok(Array.isArray(validation.issue) && validation.issue.length);
  for (const issue of validation.issue) assert.ok(['information', 'warning'].includes(issue.severity));
  const saved = await ok(access, endpoint + '/' + updated.id, { method: 'PUT', body: updated });
  assert.equal(resourceId(saved), updated.id);
  assert.deepEqual(saved.valueQuantity, updated.valueQuantity);
  const file = await uploadBinary(access);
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
  assert.ok(phase === 'restart' || phase === 'rollback');
  const writes: Awaited<ReturnType<typeof writeOnBun>> = await Bun.file('/artifacts/switch.json').json();
  const matches = await request(access, '/fhir/R4/Observation?subject=Patient/' + original.patientId);
  validateResponse(matches.status, matches.body, { kind: 'search', patientId: original.patientId, entries: 1 });
  const saved = await ok(access, '/fhir/R4/Observation/' + writes.observationId);
  assert.equal(resourceId(saved), writes.observationId);
  assertObject(saved.subject);
  assert.equal(saved.subject.reference, 'Patient/' + original.patientId);
  assert.deepEqual(saved.valueQuantity, observation(original.patientId, 42).valueQuantity);
  await verifyBinary(access, writes.file);
  const patient = await ok(access, '/fhir/R4/Patient/' + writes.patientId);
  assert.equal(resourceId(patient), writes.patientId);
  assert.deepEqual(patient.identifier, [{ system: 'https://example.test/worker', value: writes.marker }]);
  assert.equal(await waitForTask(access, writes.marker), writes.taskId);
  return { passed: true, observationId: writes.observationId, taskId: writes.taskId, botId: original.botId };
}

console.log(JSON.stringify(await rehearse(Bun.argv[2])));
