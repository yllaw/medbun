import assert from 'node:assert/strict';
import { assertObject, baseUrl, entries, observation, ok, readFixture, request, resourceId, token } from './api.ts';
import { validateResponse } from './metrics.ts';

const fixture = await readFixture();
const accessToken = await token(fixture.clientId);
const checks: string[] = [];
async function check(name: string, fn: () => Promise<void>) {
  await fn();
  checks.push(name);
  console.log(JSON.stringify({ check: name, passed: true }));
}
await check('OAuth client credentials and authenticated Patient read', async () => {
  const response = await request(accessToken, `/fhir/R4/Patient/${fixture.patientIds[0]}`);
  validateResponse(response.status, response.body, { kind: 'patient', id: fixture.patientIds[0] });
});
await check('Unauthenticated access is denied', async () => {
  const response = await fetch(`${baseUrl}/fhir/R4/Patient/${fixture.patientIds[0]}`);
  assert.equal(response.status, 401);
  await response.text();
});
await check('Invalid FHIR is rejected', async () => {
  const response = await request(accessToken, '/fhir/R4/Observation', { body: { resourceType: 'Observation', status: 'not-a-valid-status' } });
  assert.ok(response.status >= 400 && response.status < 500);
  assertObject(response.body);
  assert.equal(response.body.resourceType, 'OperationOutcome');
});
await check('Search returns 20 correctly ordered matching Observations', async () => {
  const response = await request(accessToken, `/fhir/R4/Observation?subject=Patient/${fixture.patientIds[0]}&_sort=-date&_count=20`);
  validateResponse(response.status, response.body, { kind: 'search', patientId: fixture.patientIds[0], entries: 20 });
});
await check('FHIR transaction writes three persisted resources', async () => {
  const entry = Array.from({ length: 3 }, (_, i) => ({ request: { method: 'POST', url: 'Observation' }, resource: observation(fixture.patientIds[0], i) }));
  const response = await request(accessToken, '/fhir/R4', { body: { resourceType: 'Bundle', type: 'transaction', entry } });
  validateResponse(response.status, response.body, { kind: 'transaction', entries: 3 });
  for (const result of entries(response.body)) {
    assertObject(result);
    const saved = await ok(accessToken, `/fhir/R4/Observation/${resourceId(result.resource)}`);
    assertObject(saved.subject);
    assert.equal(saved.subject.reference, `Patient/${fixture.patientIds[0]}`);
  }
});
await check('Failed transaction rolls back earlier entry', async () => {
  const marker = crypto.randomUUID();
  const response = await request(accessToken, '/fhir/R4', { body: { resourceType: 'Bundle', type: 'transaction', entry: [
    { request: { method: 'POST', url: 'Patient' }, resource: { resourceType: 'Patient', identifier: [{ system: 'https://example.test/rollback', value: marker }] } },
    { request: { method: 'POST', url: 'Observation' }, resource: { resourceType: 'Observation', status: 'not-a-valid-status' } },
  ] } });
  await Bun.write('/artifacts/rollback-response.json', JSON.stringify(response, null, 2));
  assert.ok(response.status >= 400, `Rollback response HTTP ${response.status}: ${JSON.stringify(response.body).slice(0, 1000)}`);
  const result = await ok(accessToken, `/fhir/R4/Patient?identifier=https://example.test/rollback|${marker}`);
  assert.equal(result.entry ? entries(result).length : 0, 0);
});
await check('Trusted VM Bot executes stored JavaScript', async () => {
  const response = await request(accessToken, `/fhir/R4/Bot/${fixture.botId}/$execute`, { body: {} });
  validateResponse(response.status, response.body, { kind: 'bot' });
});
await check('Redis/BullMQ subscription dispatch executes a Bot that persists a Task', async () => {
  const marker = crypto.randomUUID();
  const code = `exports.handler = async function (medplum) { return medplum.createResource({resourceType:'Task',status:'completed',intent:'order',identifier:[{system:'https://example.test/worker',value:'${marker}'}],description:'Synthetic subscription compatibility check'}); };`;
  const bot = await ok(await token(), `/admin/projects/${fixture.projectId}/bot`, { body: { name: 'Synthetic queue smoke', runtimeVersion: 'vmcontext', executableCode: { contentType: 'application/javascript', title: 'index.js', data: Buffer.from(code).toString('base64') } } });
  await ok(accessToken, '/fhir/R4/Subscription', { body: { resourceType: 'Subscription', status: 'active', reason: 'Synthetic runtime compatibility check', criteria: `Patient?identifier=https://example.test/worker|${marker}`, channel: { type: 'rest-hook', endpoint: `Bot/${resourceId(bot)}`, payload: 'application/fhir+json' } } });
  await ok(accessToken, '/fhir/R4/Patient', { body: { resourceType: 'Patient', identifier: [{ system: 'https://example.test/worker', value: marker }], name: [{ text: 'Synthetic queue trigger' }] } });
  for (let i = 0; i < 100; i++) {
    const result = await ok(accessToken, `/fhir/R4/Task?identifier=https://example.test/worker|${marker}`);
    const tasks = result.entry && entries(result);
    if (Array.isArray(tasks) && tasks.length) {
      const [task] = tasks;
      assertObject(task);
      assertObject(task.resource);
      assert.equal(task.resource.status, 'completed');
      return;
    }
    await Bun.sleep(300);
  }
  throw new Error('Subscription did not persist expected Task within 30 seconds');
});
await check('A second project cannot read the benchmark Patient', async () => {
  const admin = await token();
  const project = await ok(admin, '/fhir/R4/Project/$init', { body: { resourceType: 'Parameters', parameter: [{ name: 'name', valueString: 'Synthetic other project' }] } });
  const client = await ok(admin, `/admin/projects/${resourceId(project)}/client`, { body: { name: 'Synthetic isolation client', secret: 'synthetic-local-only' } });
  const otherToken = await token(resourceId(client));
  const response = await request(otherToken, `/fhir/R4/Patient/${fixture.patientIds[0]}`);
  assert.ok([403, 404].includes(response.status));
});
console.log(JSON.stringify({ passed: checks.length, checks }));
