import assert from 'node:assert/strict';
import { assertObject, entries, observation, request, resourceId } from './api.ts';
import { exerciseAuthorization } from './authorization-probe.ts';
import type { Scenario } from './differential.ts';
import { createProject } from './fixture.ts';
import { validateResponse } from './metrics.ts';

export { authorizationStatus } from './authorization-probe.ts';

type Project = Awaited<ReturnType<typeof createProject>>;

export const expectedStatus = { create: 201, update: 200, read: 200, transaction: 200, reject: 400, search: 200 };

export function normalizeResponses(responses: unknown, ids: Map<string, string>) {
  return JSON.parse(JSON.stringify(responses, (key, value) => {
    if (key === 'meta' && value?.lastUpdated) {
      assert.ok(Number.isFinite(Date.parse(value.lastUpdated)), 'Invalid lastUpdated timestamp');
      return { ...value, lastUpdated: '<timestamp>' };
    }
    if (key === 'extension' && Array.isArray(value)) {
      return value.filter(ext => ext.url !== 'https://medplum.com/fhir/StructureDefinition/tracing');
    }
    if (typeof value === 'string' && ['id', 'reference', 'versionId', 'location', 'fullUrl', 'url', 'project'].includes(key)) {
      return value.replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, id => ids.get(id) ?? id);
    }
    return value;
  }));
}

async function exercise(project: Project, input: Scenario, index: number) {
  const ids = new Map([[project.projectId, '<project>'], [project.clientId, '<client>']]);
  const responses: Record<string, unknown> = {};
  async function step(name: keyof typeof expectedStatus, path: string, body?: object, method?: string) {
    const status = expectedStatus[name];
    const response = await request(project.accessToken, '/fhir/R4' + path, { body, method });
    assert.equal(response.status, status, `${name} returned HTTP ${response.status}, expected ${status}`);
    assertObject(response.body);
    responses[name] = { status: response.status, type: response.headers['content-type'], body: response.body };
    return response.body;
  }

  function register(resource: Record<string, unknown>, name: string) {
    const id = resourceId(resource);
    assert.ok(!ids.has(id), 'Repeated resource ID');
    ids.set(id, name);
    return id;
  }

  function version(resource: Record<string, unknown>, name: string) {
    assertObject(resource.meta);
    const id = resource.meta.versionId;
    assert.ok(typeof id === 'string' && id && !ids.has(id), 'Missing or repeated version ID');
    ids.set(id, name);
  }

  const { active, birthDate, family, given, values } = input;
  const patient = {
    resourceType: 'Patient', active, birthDate, name: [{ family, given: [given] }],
    identifier: [{ system: 'https://example.test/differential', value: String(index) }],
  };
  const created = await step('create', '/Patient', patient);
  assert.partialDeepStrictEqual(created, patient);
  const id = register(created, '<patient>');
  version(created, '<original>');
  const path = '/Patient/' + id;
  const updated = await step('update', path, { ...patient, id, active: !active }, 'PUT');
  assert.equal(resourceId(updated), id);
  version(updated, '<updated>');
  const read = await step('read', path);
  assertObject(updated.meta);
  assert.partialDeepStrictEqual(read, { ...patient, id, active: !active, meta: { versionId: updated.meta.versionId } });

  const entry = values.map((value, position) => ({
    request: { method: 'POST', url: 'Observation' },
    resource: { ...observation(id, position), valueQuantity: { value, unit: 'synthetic units' } },
  }));
  const bundle = { resourceType: 'Bundle', type: 'transaction', entry };
  const writes = await step('transaction', '', bundle);
  validateResponse(200, writes, { kind: 'transaction', entries: entry.length });
  const saved = entries(writes).map((write, i) => {
    assertObject(write);
    assertObject(write.resource);
    version(write.resource, `<version-${i}>`);
    return register(write.resource, `<observation-${i}>`);
  });

  const rejected = await step('reject', '', { ...bundle, entry: [
    entry[0], { request: entry[0].request, resource: { resourceType: 'Observation', status: 'final' } },
  ] });
  assert.equal(rejected.resourceType, 'OperationOutcome');
  assert.ok(Array.isArray(rejected.issue) && rejected.issue.length);
  const search = await step('search', `/Observation?subject=Patient/${id}&_sort=-date&_count=${values.length + 1}`);
  validateResponse(200, search, { kind: 'search', patientId: id, entries: values.length });
  for (const [i, match] of entries(search).entries()) {
    assertObject(match);
    const position = saved.length - 1 - i;
    assert.partialDeepStrictEqual(match.resource, { ...entry[position].resource, id: saved[position] });
  }
  return normalizeResponses(responses, ids);
}

if (import.meta.main) {
  const cases: Scenario[] = await Bun.file('/artifacts/cases.json').json();
  const project = await createProject();
  const results = [];
  for (const [index, input] of cases.entries()) {
    try {
      results.push(await exercise(project, input, index));
    } catch (cause) {
      throw new Error(`Failed FHIR case ${index + 1}: ${JSON.stringify(input)}`, { cause });
    }
  }
  const { responses, ids } = await exerciseAuthorization(project);
  console.log(JSON.stringify({ cases: results, authorization: normalizeResponses(responses, ids) }));
}
