import assert from 'node:assert/strict';
import { assertObject, resourceId } from './api.ts';

export const system = 'https://example.test/recovery';

export async function reconcileWrites(acknowledged: ReadonlyMap<string, string>, ambiguous: ReadonlySet<string>,
  search: (value: string) => Promise<Record<string, unknown>>) {
  assert.equal(new Set(acknowledged.values()).size, acknowledged.size, 'Patient ID reused');
  let found = 0;
  for (const value of [...acknowledged.keys(), ...ambiguous]) {
    const bundle = await search(value);
    assert.equal(bundle.resourceType, 'Bundle');
    const entries = bundle.entry ?? [];
    assert.ok(Array.isArray(entries) && entries.length <= 1, 'Duplicate Patient identifier');
    if (typeof bundle.total === 'number') assert.equal(bundle.total, entries.length, 'Incomplete Patient search');
    if (!entries.length) {
      assert.ok(ambiguous.has(value), 'Missing acknowledged Patient');
      continue;
    }
    const patient = entries[0].resource;
    assertObject(patient);
    assert.equal(patient.resourceType, 'Patient');
    assert.deepEqual(patient.identifier, [{ system, value }]);
    const id = resourceId(patient);
    if (ambiguous.has(value)) found++;
    else assert.equal(id, acknowledged.get(value), 'Acknowledged Patient ID changed');
  }
  return { verifiedWrites: acknowledged.size, ambiguousFound: found, ambiguousAbsent: ambiguous.size - found };
}
