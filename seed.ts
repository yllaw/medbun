import { assertObject, entries, observation, ok, resourceId } from './api.ts';
import { createProject } from './fixture.ts';
import { validateResponse } from './metrics.ts';

const { projectId, clientId, botId, accessToken } = await createProject();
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
