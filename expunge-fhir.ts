import assert from 'node:assert/strict';
import { assertObject, entries, ok, request, resourceId, token } from './api.ts';
import { createProject } from './fixture.ts';

export type Scenario = 'retained' | 'expunged' | 'transient';
export type Fixture = {
  clientId: string;
  subscriptions: string[];
  documents: { scenario: Scenario; id: string; versionId: string }[];
};

const path = '/fhir/R4/DocumentReference';

function deliveryBot(index: number) {
  return `exports.handler = async function (medplum, event) {
    const deleted = event.input.deletedResource;
    const document = deleted ?? event.input;
    return medplum.createResource({
      resourceType: 'Task', status: 'completed', intent: 'order',
      description: [${index}, deleted ? 'delete' : 'create', document.id, document.meta.versionId].join('/')
    });
  };`;
}

async function tasks(access: string) {
  const bundle = await ok(access, '/fhir/R4/Task?_count=20');
  if (!bundle.entry) return [];
  return entries(bundle).map(entry => {
    assertObject(entry);
    assertObject(entry.resource);
    assert.equal(entry.resource.status, 'completed');
    assert.ok(typeof entry.resource.description === 'string');
    return entry.resource.description;
  });
}

function labels(fixture: Fixture, scenario?: Scenario) {
  return fixture.documents.filter(doc => !scenario || doc.scenario === scenario).flatMap(({ id, versionId }) =>
    fixture.subscriptions.map((_, index) => [index, scenario ? 'delete' : 'create', id, versionId].join('/')));
}

export async function prepare(): Promise<Fixture> {
  const { projectId, clientId, accessToken } = await createProject();
  const fixture: Fixture = { clientId, subscriptions: [], documents: [] };
  const admin = await token();
  for (const index of [0, 1]) {
    const bot = await ok(admin, `/admin/projects/${projectId}/bot`, { body: {
      name: 'Synthetic delivery ' + index, runtimeVersion: 'vmcontext',
      executableCode: { contentType: 'application/javascript', title: 'index.js', data: Buffer.from(deliveryBot(index)).toString('base64') },
    } });
    const subscription = await ok(accessToken, '/fhir/R4/Subscription', { body: {
      resourceType: 'Subscription', status: 'active', reason: 'Synthetic delete delivery check',
      criteria: 'DocumentReference?status=current',
      channel: { type: 'rest-hook', endpoint: `Bot/${resourceId(bot)}`, payload: 'application/fhir+json' },
    } });
    fixture.subscriptions.push(resourceId(subscription));
  }

  for (const scenario of ['retained', 'expunged', 'transient'] as const) {
    const document = await ok(accessToken, path, { body: {
      resourceType: 'DocumentReference', status: 'current',
      content: [{ attachment: { contentType: 'text/plain', url: 'https://example.test/' + scenario } }],
    } });
    assertObject(document.meta);
    const { versionId } = document.meta;
    assert.ok(typeof versionId === 'string' && versionId);
    fixture.documents.push({ scenario, id: resourceId(document), versionId });
  }

  const expected = labels(fixture);
  const deadline = performance.now() + 30_000;
  while (performance.now() < deadline) {
    const actual = await tasks(accessToken);
    if (actual.length >= expected.length) {
      assert.deepEqual(actual.sort(), expected.sort());
      return fixture;
    }
    await Bun.sleep(200);
  }
  throw new Error('Timed out waiting for both Bots to receive all three creates');
}

export async function remove(fixture: Fixture) {
  const access = await token(fixture.clientId);
  for (const { id, versionId } of fixture.documents) {
    const { status } = await request(access, `${path}/${id}`, { method: 'DELETE', headers: { 'If-Match': `W/"${versionId}"` } });
    assert.ok(status === 200 || status === 204, `DELETE returned HTTP ${status}`);
  }
}

export async function expunge(fixture: Fixture) {
  const access = await token(fixture.clientId);
  const target = fixture.documents.find(doc => doc.scenario === 'expunged');
  assert.ok(target);
  await ok(access, `${path}/${target.id}/$expunge`, { body: {} });
  for (const { scenario, id, versionId } of fixture.documents) {
    const result = await request(access, `${path}/${id}/_history/${versionId}`);
    assert.equal(result.status, scenario === 'expunged' ? 404 : 200, `Unexpected version read for ${scenario}`);
    if (scenario !== 'expunged') assert.partialDeepStrictEqual(result.body, { id, meta: { versionId } });
  }
}

export async function effects(fixture: Fixture): Promise<Record<Scenario, number>> {
  const actual = await tasks(await token(fixture.clientId));
  const expected = labels(fixture);
  const counts = { retained: 0, expunged: 0, transient: 0 };
  for (const { scenario } of fixture.documents) {
    const observed = labels(fixture, scenario).filter(label => actual.includes(label));
    counts[scenario] = observed.length;
    expected.push(...observed);
  }
  assert.deepEqual(actual.sort(), expected.sort(), 'Missing, duplicate or unexpected Bot effects');
  assert.equal(counts.retained, 2);
  assert.equal(counts.expunged, 0);
  assert.ok(counts.transient === 0 || counts.transient === 2);
  return counts;
}
