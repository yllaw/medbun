import assert from 'node:assert/strict';
import { assertObject, entries, ok, request, resourceId } from './api.ts';
import { createProject } from './fixture.ts';
import { validateResponse } from './metrics.ts';

export const authorizationStatus = {
  read: 200, update: 200, deniedRead: 404, deniedWrite: 404, ownerRead: 200, stale: 412, staleRead: 200,
  reject: 412, rollbackRead: 200, rollbackSearch: 200, commit: 200, commitRead: 200, commitSearch: 200,
};

type Caller = { projectId: string; clientId: string; practitioner: string };
type DelegatedPatient = Caller & { id: string; accounts: { reference: string }[]; active: boolean };

function attribution({ projectId, clientId, practitioner }: Caller) {
  return { project: projectId, author: { reference: 'ClientApplication/' + clientId }, onBehalfOf: { reference: practitioner } };
}

function version(resource: unknown) {
  assertObject(resource);
  assertObject(resource.meta);
  const id = resource.meta.versionId;
  assert.ok(typeof id === 'string' && id, 'Missing version ID');
  return id;
}

export function assertDelegatedPatient(resource: unknown, expected: DelegatedPatient) {
  const { id, accounts, active } = expected;
  assertObject(resource);
  assertObject(resource.meta);
  assert.partialDeepStrictEqual(resource, {
    resourceType: 'Patient', id, active, meta: attribution(expected),
  });
  assert.deepEqual(resource.meta.accounts, accounts);
  return version(resource);
}

export async function exerciseAuthorization({ accessToken, projectId, clientId }: Awaited<ReturnType<typeof createProject>>) {
  const responses: Record<string, unknown> = {};
  async function step(
    name: keyof typeof authorizationStatus, path: string, options?: Parameters<typeof request>[2], token = accessToken,
  ) {
    const { status, headers, body } = await request(token, '/fhir/R4' + path, options);
    assert.equal(status, authorizationStatus[name], 'Unexpected HTTP status for ' + name);
    assertObject(body);
    if (status >= 400) {
      assert.equal(body.resourceType, 'OperationOutcome');
      assert.ok(Array.isArray(body.issue) && body.issue.length);
    }
    responses[name] = { status, type: headers['content-type'], body };
    return body;
  }

  const membership = await ok(accessToken, `/admin/projects/${projectId}/invite`, { body: {
    resourceType: 'Practitioner', firstName: 'Synthetic', lastName: 'Caller', externalId: crypto.randomUUID(), sendEmail: false,
  } });
  assert.equal(membership.resourceType, 'ProjectMembership');
  assert.ok(!membership.admin);
  assertObject(membership.profile);
  const practitioner = membership.profile.reference;
  assert.ok(typeof practitioner === 'string' && /^Practitioner\/[^/]+$/.test(practitioner));
  const headers = { 'X-Medplum-On-Behalf-Of': 'ProjectMembership/' + resourceId(membership) };

  const organizations = [];
  for (const name of ['Synthetic clinic', 'Synthetic lab']) {
    const org = await ok(accessToken, '/fhir/R4/Organization', { body: { resourceType: 'Organization', name } });
    organizations.push(resourceId(org));
  }
  const accounts = organizations.map(id => ({ reference: 'Organization/' + id }));
  const patient = { resourceType: 'Patient', active: true, meta: { accounts } };
  const original = await ok(accessToken, '/fhir/R4/Patient', { body: patient });
  const id = resourceId(original);
  const path = '/Patient/' + id;
  const first = version(original);
  const read = await step('read', path, { headers });
  assert.partialDeepStrictEqual(read, { ...patient, id, meta: { ...patient.meta, project: projectId, versionId: first } });

  const expected = { id, projectId, clientId, practitioner, accounts, active: false };
  const body = { resourceType: 'Patient', id, active: false };
  const conditional = { method: 'PUT', headers: { ...headers, 'If-Match': `W/"${first}"` } };
  const update = await step('update', path, { ...conditional, body });
  const current = assertDelegatedPatient(update, expected);
  assert.notEqual(current, first);

  const other = await createProject();
  const foreign = await ok(other.accessToken, '/fhir/R4/Patient', { body: { resourceType: 'Patient', active: true } });
  const foreignId = resourceId(foreign);
  const foreignPath = '/Patient/' + foreignId;
  await step('deniedRead', foreignPath, { headers });
  await step('deniedWrite', foreignPath, { headers, method: 'PUT', body: { ...body, id: foreignId } });
  const ownerRead = await step('ownerRead', foreignPath, undefined, other.accessToken);
  assert.partialDeepStrictEqual(ownerRead, {
    resourceType: 'Patient', id: foreignId, active: true, meta: { project: other.projectId, versionId: version(foreign) },
  });

  const restore = { ...body, active: true };
  await step('stale', path, { ...conditional, body: restore });
  assert.equal(assertDelegatedPatient(await step('staleRead', path), expected), current);

  const marker = { system: 'https://example.test/authorization', value: 'transaction' };
  const create = { resourceType: 'Patient', identifier: [marker] };
  const search = `/Patient?identifier=${marker.system}|${marker.value}&_count=2&_total=accurate`;
  function transaction(ifMatch: string) {
    return { headers, body: { resourceType: 'Bundle', type: 'transaction', entry: [
      { request: { method: 'POST', url: 'Patient' }, resource: create },
      { request: { method: 'PUT', url: 'Patient/' + id, ifMatch: `W/"${ifMatch}"` }, resource: restore },
    ] } };
  }
  await step('reject', '', transaction(first));
  assert.equal(assertDelegatedPatient(await step('rollbackRead', path), expected), current);
  const rollback = await step('rollbackSearch', search);
  assert.partialDeepStrictEqual(rollback, { resourceType: 'Bundle', type: 'searchset', total: 0 });
  assert.deepEqual(rollback.entry ?? [], []);

  const committed = await step('commit', '', transaction(current));
  validateResponse(200, committed, { kind: 'transaction', entries: 2 });
  const [inserted, updated] = entries(committed);
  assertObject(inserted);
  assertObject(updated);
  const final = assertDelegatedPatient(await step('commitRead', path), { ...expected, active: true });
  assert.equal(final, version(updated.resource));
  assert.equal(resourceId(updated.resource), id);
  const saved = await step('commitSearch', search);
  assert.partialDeepStrictEqual(saved, { resourceType: 'Bundle', type: 'searchset', total: 1 });
  const matches = entries(saved);
  assert.equal(matches.length, 1);
  const createdId = resourceId(inserted.resource);
  const createdVersion = version(inserted.resource);
  assert.partialDeepStrictEqual(matches[0], {
    resource: { ...create, id: createdId, meta: { ...attribution(expected), versionId: createdVersion } },
  });

  const ids = new Map<string, string>();
  for (const [name, value] of Object.entries({
    project: projectId, client: clientId, practitioner: practitioner.split('/')[1], clinic: organizations[0], lab: organizations[1],
    patient: id, first, current, final, otherProject: other.projectId, otherClient: other.clientId,
    otherPatient: foreignId, otherVersion: version(foreign), created: createdId, createdVersion,
  })) {
    assert.ok(!ids.has(value), 'Repeated fixture ID or version for ' + name);
    ids.set(value, `<${name}>`);
  }
  return { responses, ids };
}
