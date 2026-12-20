import { expect, test } from 'bun:test';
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

test('comparison rejects incomplete runs and identifies the differing scenario and step', async () => {
  const cases = (await generateCases(42)).slice(0, 2);
  const patient = { status: 200, body: { resourceType: 'Patient', active: true } };
  const result = {
    create: { ...patient, status: 201 }, update: patient, read: patient,
    transaction: { status: 200, body: { type: 'transaction-response' } },
    reject: { status: 400, body: { issue: [{ code: 'structure' }] } },
    search: { status: 200, body: { entry: [1, 2] } },
  };
  const node = [result, result];
  compareResults(cases, node, structuredClone(node));
  expect(() => compareResults(cases, node, [result])).toThrow('Incomplete Medbun');
  expect(() => compareResults(cases, [{}, {}], [{}, {}])).toThrow('case 1, create');
  for (const [step, change] of Object.entries({
    update: { ...patient, status: 201 },
    read: { ...patient, body: { ...patient.body, active: false } },
    reject: { status: 400, body: { issue: [{ code: 'invalid' }] } },
    search: { status: 200, body: { entry: [2, 1] } },
  })) {
    const bun = [result, { ...result, [step]: change }];
    expect(() => compareResults(cases, node, bun)).toThrow(`case 2, ${step}`);
  }
});
