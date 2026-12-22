import { expect, test } from 'bun:test';
import { reconcileWrites, system } from './resilience-writes.ts';

const committed = new Map([['known', 'original']]);
const ambiguous = new Set(['timeout', 'disconnect']);
function bundle(value: string, id = 'original') {
  return { resourceType: 'Bundle', entry: [{ resource: { resourceType: 'Patient', id, identifier: [{ system, value }] } }] };
}

test('acknowledgements and unknown outcomes reconcile separately without retrying a write', async () => {
  const result = await reconcileWrites(committed, ambiguous, async value => value === 'disconnect' ?
    { resourceType: 'Bundle', total: 0 } : bundle(value, value === 'known' ? 'original' : 'late'));
  expect(result).toEqual({ verifiedWrites: 1, ambiguousFound: 1, ambiguousAbsent: 1 });
});

test('read-back fails for missing, changed, or duplicate acknowledgements and duplicate ambiguous writes', async () => {
  const hit = bundle('known');
  for (const result of [
    { resourceType: 'Bundle' }, bundle('known', 'another'), bundle('wrong'), { ...hit, total: 2 },
    { ...hit, entry: [...hit.entry, ...hit.entry] },
  ]) await expect(reconcileWrites(committed, ambiguous, async () => result)).rejects.toThrow();
  await expect(reconcileWrites(committed, ambiguous, async value =>
    value === 'known' ? hit : { ...bundle(value), total: 2 })).rejects.toThrow();
});
