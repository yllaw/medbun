import assert from 'node:assert/strict';
import { assertObject, entries, observation, ok, resourceId, syntheticSecret, token } from './api.ts';
import { validateResponse } from './metrics.ts';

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
const bot = await ok(admin, `/admin/projects/${projectId}/bot`, { body: {
  name: 'Synthetic compatibility bot', runtimeVersion: 'vmcontext',
  executableCode: { contentType: 'application/javascript', title: 'index.js', data: Buffer.from(code).toString('base64') },
} });

const botId = resourceId(bot);
const patientIds: string[] = [];
for (let offset = 0; offset < 500; offset += 50) {
  const entry = Array.from({ length: 50 }, (_, i) => ({
    request: { method: 'POST', url: 'Patient' },
    resource: { resourceType: 'Patient', identifier: [{ system: 'https://example.test/prototype', value: String(offset + i) }], name: [{ family: 'Synthetic', given: [`Test Patient ${offset + i}`] }], birthDate: '2000-01-01', active: true },
  }));
  const bundle = await ok(accessToken, '/fhir/R4', { body: { resourceType: 'Bundle', type: 'transaction', entry } });
  validateResponse(200, bundle, { kind: 'transaction', entries: 50 });
  for (const result of entries(bundle)) {
    assertObject(result);
    patientIds.push(resourceId(result.resource));
  }
}
for (let offset = 0; offset < patientIds.length; offset += 5) {
  const entry = patientIds.slice(offset, offset + 5).flatMap((id) => Array.from({ length: 20 }, (_, i) => ({ request: { method: 'POST', url: 'Observation' }, resource: observation(id, i) })));
  const bundle = await ok(accessToken, '/fhir/R4', { body: { resourceType: 'Bundle', type: 'transaction', entry } });
  validateResponse(200, bundle, { kind: 'transaction', entries: 100 });
  if (offset % 100 === 0) console.log(JSON.stringify({ seededPatients: offset + 5, observations: (offset + 5) * 20 }));
}

const fixture = { projectId, clientId, patientIds, botId, patientCount: 500, observationCount: 10000 };
await Bun.write('/artifacts/fixture.json', JSON.stringify(fixture, null, 2));
console.log(JSON.stringify({ seedComplete: true, patientCount: 500, observationCount: 10000, bot: Boolean(botId) }));
