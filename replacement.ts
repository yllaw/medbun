import assert from 'node:assert/strict';
import { join } from 'node:path';
import { assertObject } from './api.ts';
import { pendingRetry, verifyDrained } from './replacement-queue.ts';
import { withTestStack } from './test-stack.ts';

const pairs = [['bun', 'bun'], ['bun', 'node'], ['node', 'node']] as const;
const failures: string[] = [];

for (const [from, to] of pairs) {
  const pair = `${from} to ${to}`;
  await withTestStack('replacement', async (directory, probe, { workers, redis }) => {
    console.log(`Testing ${pair} replacement. Evidence in ${directory}`);
    const pending = await probe(from, 'replacement-probe.ts', 'start');
    assertObject(pending);
    const { clientId, marker, patientId, taskId } = pending;
    assert.ok(typeof clientId === 'string' && typeof marker === 'string');
    assert.ok(typeof patientId === 'string' && typeof taskId === 'string');
    const firstAttempt = pendingRetry(redis, patientId);
    const handoff = { clientId, marker, patientId, taskId, ...firstAttempt, worker: workers[0] };
    await Bun.write(join(directory, 'pending.json'), JSON.stringify(handoff, null, 2));

    const completed = await probe(to, 'replacement-probe.ts', 'complete');
    assert.deepEqual(completed, { taskId, status: 'completed' });
    const [first, second] = workers;
    assert.notEqual(first.container, second.container, 'Replacement reused the original container');
    assert.ok(Date.parse(first.finishedAt) <= Date.parse(second.startedAt), 'Worker lifetimes overlapped');
    const retry = verifyDrained(redis, firstAttempt.jobId, patientId);
    const result = { marker, patientId, taskId, workers: [{ ...first, ...firstAttempt }, { ...second, ...retry }], passed: true };
    await Bun.write(join(directory, 'result.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result));
  }).catch((error) => {
    console.error(`Replacement failed for ${pair}`, error);
    failures.push(pair);
  });
}
if (failures.length) throw new Error('Worker replacement failed for ' + failures.join(', '));
