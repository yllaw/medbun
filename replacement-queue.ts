import assert from 'node:assert/strict';

type Redis = (...args: string[]) => string;
const queue = 'bull:SubscriptionQueue:';

function attempt(redis: Redis, jobId: string, patientId: string, expected: number) {
  const [data, started, made, processedOn] = redis('HMGET', queue + jobId, 'data', 'ats', 'atm', 'processedOn').split('\n');
  assert.ok(data, 'Missing subscription job ' + jobId);
  assert.partialDeepStrictEqual(JSON.parse(data), { resourceType: 'Patient', id: patientId });
  assert.equal(started, String(expected), 'Unexpected subscription attempts started');
  assert.equal(made, String(expected), 'Unexpected subscription attempts finished');
  return { jobId, attempt: expected, processedAt: new Date(Number(processedOn)).toISOString() };
}

export function pendingRetry(redis: Redis, patientId: string) {
  const jobId = redis('ZRANGE', queue + 'delayed', '0', '-1');
  assert.match(jobId, /^\d+$/, 'Expected one delayed subscription after the first worker exited');
  return attempt(redis, jobId, patientId, 1);
}

export function verifyDrained(redis: Redis, jobId: string, patientId: string) {
  assert.equal(redis('ZRANGE', queue + 'completed', '0', '-1'), jobId, 'Expected only the original subscription job to complete');
  const outstanding = ['wait', 'active', 'delayed', 'paused', 'prioritized', 'waiting-children', 'failed'];
  assert.equal(redis('EXISTS', ...outstanding.map(key => queue + key)), '0', 'Subscription work remains after replacement');
  return attempt(redis, jobId, patientId, 2);
}
