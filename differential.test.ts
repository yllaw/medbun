import { expect, test } from 'bun:test';
import { assertDelegatedPatient } from './authorization-probe.ts';
import { normalizeResponses } from './differential-probe.ts';
import { compareResults, generateCases } from './differential.ts';

test('a seed replays the same FHIR inputs and another seed changes them', async () => {
  const cases = await generateCases(42);
  expect(cases).toHaveLength(12);
  expect(await generateCases(42)).toEqual(cases);
  expect(await generateCases(43)).not.toEqual(cases);
});

test('only known identities, server timestamps and trace metadata vary between runs', () => {
  const id = crypto.randomUUID();
  const other = crypto.randomUUID();
  const stable = { url: 'https://example.test/extension', valueString: id };
  const result = normalizeResponses({
    id, subject: { reference: `Patient/${other}` }, fullUrl: `http://server:8103/fhir/R4/Patient/${id}`,
    meta: { lastUpdated: '2026-12-20T00:00:00Z', versionId: other },
    effectiveDateTime: '2026-12-19T01:02:03Z',
    extension: [{ url: 'https://medplum.com/fhir/StructureDefinition/tracing', valueId: other }, stable],
  }, new Map([[id, '<patient>']]));
  expect(result).toEqual({
    id: '<patient>', subject: { reference: `Patient/${other}` }, fullUrl: 'http://server:8103/fhir/R4/Patient/<patient>',
    meta: { lastUpdated: '<timestamp>', versionId: other },
    effectiveDateTime: '2026-12-19T01:02:03Z', extension: [stable],
  });
});

function report() {
  const patient = { status: 200, body: { resourceType: 'Patient', active: true } };
  const result = {
    create: { ...patient, status: 201 }, update: patient, read: patient,
    transaction: { status: 200, body: { type: 'transaction-response' } },
    reject: { status: 400, body: { issue: [{ code: 'structure' }] } },
    search: { status: 200, body: { entry: [1, 2] } },
  };
  const denied = { status: 404, body: { resourceType: 'OperationOutcome' } };
  const stale = { ...denied, status: 412 };
  return {
    cases: [result, result],
    authorization: {
      read: patient, update: patient, deniedRead: denied, deniedWrite: { ...denied }, ownerRead: patient,
      stale, staleRead: patient, reject: stale, rollbackRead: patient, rollbackSearch: { status: 200, body: { total: 0 } },
      commit: result.transaction, commitRead: patient, commitSearch: { status: 200, body: { total: 1 } },
    },
  };
}

test('comparison rejects incomplete runs and identifies the differing scenario and step', async () => {
  const cases = (await generateCases(42)).slice(0, 2);
  const node = report();
  const [result] = node.cases;
  const patient = result.read;
  compareResults(cases, node, structuredClone(node));
  expect(() => compareResults(cases, node, { ...node, cases: [result] })).toThrow('Incomplete Medbun');
  const empty = { ...node, cases: [{}, {}] };
  expect(() => compareResults(cases, empty, empty)).toThrow('case 1, create');
  for (const [step, change] of Object.entries({
    update: { ...patient, status: 201 },
    read: { ...patient, body: { ...patient.body, active: false } },
    reject: { status: 400, body: { issue: [{ code: 'invalid' }] } },
    search: { status: 200, body: { entry: [2, 1] } },
  })) {
    const bun = { ...node, cases: [result, { ...result, [step]: change }] };
    expect(() => compareResults(cases, node, bun)).toThrow(`case 2, ${step}`);
  }
});

test('authorization results must be complete and match even when the generated cases pass', async () => {
  const cases = (await generateCases(42)).slice(0, 2);
  const node = report();
  for (const [step, change] of Object.entries({
    deniedRead: node.authorization.read,
    ownerRead: undefined,
    stale: { status: 200, body: {} },
    rollbackSearch: node.authorization.commitSearch,
  })) {
    const bun = { ...node, authorization: { ...node.authorization, [step]: change } };
    expect(() => compareResults(cases, node, bun)).toThrow(`authorization, ${step}`);
  }
  const wrong = report();
  wrong.authorization.deniedWrite.status = 200;
  expect(() => compareResults(cases, wrong, wrong)).toThrow('authorization, deniedWrite');
});

test('a delegated update records both actors and preserves the project and all accounts', () => {
  const accounts = [{ reference: 'Organization/clinic' }, { reference: 'Organization/lab' }];
  const expected = { id: 'patient', projectId: 'project', clientId: 'app', practitioner: 'Practitioner/user', accounts, active: false };
  const meta = {
    versionId: 'updated', project: 'project', author: { reference: 'ClientApplication/app' },
    onBehalfOf: { reference: 'Practitioner/user' }, accounts,
  };
  const patient = { resourceType: 'Patient', id: 'patient', active: false, meta };
  expect(assertDelegatedPatient(patient, expected)).toBe('updated');
  for (const change of [
    { author: meta.onBehalfOf }, { onBehalfOf: meta.author }, { project: 'other' },
    { accounts: [accounts[0]] }, { accounts: [...accounts, { reference: 'Organization/other' }] },
  ]) {
    expect(() => assertDelegatedPatient({ ...patient, meta: { ...meta, ...change } }, expected)).toThrow();
  }
});
