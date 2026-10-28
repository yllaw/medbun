import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { ok, token, syntheticSecret, observation } from './api.mjs';
import { validateResponse } from './metrics.mjs';

const admin = await token();
const project = await ok(admin, '/fhir/R4/Project/$init', { body: { resourceType: 'Parameters', parameter: [{ name: 'name', valueString: 'Synthetic Runtime Benchmark' }] } });
assert.equal(project.resourceType, 'Project');
await ok(admin, `/fhir/R4/Project/${project.id}`, { method: 'PUT', body: { ...project, features: ['bots', 'transaction-bundles'] } });
const client = await ok(admin, `/admin/projects/${project.id}/client`, { body: { name: 'Synthetic benchmark client', secret: syntheticSecret } });
const memberships = await ok(admin, `/fhir/R4/ProjectMembership?user=ClientApplication/${client.id}`);
assert.equal(memberships.entry?.length, 1);
const membership = memberships.entry[0].resource;
await ok(admin, `/fhir/R4/ProjectMembership/${membership.id}`, { method: 'PUT', body: { ...membership, admin: true } });
const accessToken = await token(client.id);
const patientIds = [];
for (let offset = 0; offset < 500; offset += 50) {
  const entry = Array.from({ length: 50 }, (_, i) => ({
    request: { method: 'POST', url: 'Patient' },
    resource: { resourceType: 'Patient', identifier: [{ system: 'https://example.test/prototype', value: String(offset + i) }], name: [{ family: 'Synthetic', given: [`Test Patient ${offset + i}`] }], birthDate: '2000-01-01', active: true },
  }));
  const bundle = await ok(accessToken, '/fhir/R4', { body: { resourceType: 'Bundle', type: 'transaction', entry } });
  validateResponse(200, bundle, 'transaction', { entries: 50 });
  patientIds.push(...bundle.entry.map((e) => e.resource.id));
}
for (let offset = 0; offset < patientIds.length; offset += 5) {
  const entry = patientIds.slice(offset, offset + 5).flatMap((id) => Array.from({ length: 20 }, (_, i) => ({ request: { method: 'POST', url: 'Observation' }, resource: observation(id, i) })));
  const bundle = await ok(accessToken, '/fhir/R4', { body: { resourceType: 'Bundle', type: 'transaction', entry } });
  validateResponse(200, bundle, 'transaction', { entries: 100 });
  if (offset % 100 === 0) console.log(JSON.stringify({ seededPatients: offset + 5, observations: (offset + 5) * 20 }));
}

// Upstream Bot initialization persists this trusted synthetic code as Binary resources.
const code = 'exports.handler = async function () { const values = Array.from({ length: 100 }, (_, i) => i); return { ok: true, count: values.length, sum: values.reduce((a, b) => a + b, 0) }; };';
const bot = await ok(accessToken, `/admin/projects/${project.id}/bot`, { body: {
  name: 'Synthetic compatibility bot', runtimeVersion: 'vmcontext',
  executableCode: { contentType: 'application/javascript', title: 'index.js', data: Buffer.from(code).toString('base64') },
} });
const fixture = { projectId: project.id, clientId: client.id, patientIds, botId: bot.id, patientCount: 500, observationCount: 10000 };
writeFileSync('/artifacts/fixture.json', JSON.stringify(fixture, null, 2));
console.log(JSON.stringify({ seedComplete: true, patientCount: 500, observationCount: 10000, bot: Boolean(bot.id) }));
