import assert from 'node:assert/strict';
import { array2obj, createBunRedisClient, Queue } from 'bullmq';
import type { Fixture, Scenario } from './expunge-fhir.ts';

export type JobInfo = { id: string; scenario: Scenario; subscriptionId: string; documentId: string; versionId: string };
const expectations = {
  handoff: { retained: [1, 'completed'], transient: [1, 'delayed'], expunged: [1, 'delayed'] },
  terminal: { retained: [1, 'completed'], transient: [2, 'completed'], expunged: [19, 'failed'] },
} as const;
type Phase = keyof typeof expectations;
type StreamEvent = Record<string, string>;

export function openQueue(name = 'SubscriptionQueue') {
  const redis = new Bun.RedisClient('redis://redis:6379');
  return Object.assign(new Queue(name, { connection: createBunRedisClient(redis), skipMetasUpdate: true }), { redis });
}
type SubscriptionQueue = ReturnType<typeof openQueue>;

async function pauseWhenIdle(queue: SubscriptionQueue) {
  const deadline = performance.now() + 60_000;
  while (performance.now() < deadline) {
    if (await queue.getJobCountByTypes('waiting', 'active', 'prioritized', 'waiting-children') === 0) {
      await queue.pause();
      return;
    }
    await Bun.sleep(50);
  }
  throw new Error('Timed out waiting for subscription jobs to settle');
}

export async function pauseAfterCreates(queue: SubscriptionQueue) {
  await pauseWhenIdle(queue);
  assert.equal(await queue.getJobCountByTypes('delayed', 'failed'), 0, 'Create notifications did not drain');
}

export async function queued(queue: SubscriptionQueue, fixture: Fixture): Promise<JobInfo[]> {
  assert.ok(await queue.isPaused(), 'Subscription delivery must be paused before deletion');
  const expected = fixture.documents.flatMap(doc => fixture.subscriptions.map(subscriptionId => ({
    scenario: doc.scenario, documentId: doc.id, versionId: doc.versionId, subscriptionId,
  })));
  const deadline = performance.now() + 30_000;
  while (performance.now() < deadline) {
    const waiting = await queue.getWaiting();
    if (waiting.length >= expected.length) {
      assert.equal(waiting.length, expected.length);
      const jobs = expected.map(item => {
        const job = waiting.find(j => j.data.id === item.documentId && j.data.subscriptionId === item.subscriptionId);
        assert.ok(job?.id, 'Missing queued delete for ' + item.scenario);
        assert.equal(job.data.interaction, 'delete');
        assert.equal(job.data.resourceType, 'DocumentReference');
        assert.equal(job.data.versionId, item.versionId);
        assert.equal(job.attemptsStarted, 0);
        assert.equal(job.attemptsMade, 0);
        return { id: job.id, ...item };
      });
      assert.equal(new Set(jobs.map(job => job.id)).size, expected.length);
      return jobs;
    }
    await Bun.sleep(50);
  }
  throw new Error('Timed out waiting for dispatch to enqueue all delete jobs');
}

export function verifyAttempts(job: JobInfo, events: StreamEvent[], phase: Phase) {
  const trace = events.filter(e => e.jobId === job.id && ['active', 'delayed', 'completed', 'failed'].includes(e.event));
  const [expected, outcome] = expectations[phase][job.scenario];
  const transitions = Array.from({ length: expected }, (_, i) => ['active', i + 1 === expected ? outcome : 'delayed']);
  assert.deepEqual(trace.map(e => e.event), transitions.flat(), 'Unexpected attempts for ' + job.scenario + ' job ' + job.id);
  const last = trace.at(-1);
  assert.ok(last);
  if (last.event === 'failed') assert.equal(last.failedReason, 'Not found');
  return { ...job, attempts: trace.length / 2, state: last.event, reason: last.failedReason };
}

async function report(queue: SubscriptionQueue, jobs: JobInfo[], phase: Phase) {
  // BullMQ can evict finished jobs. Its event stream retains each attempt and terminal outcome.
  const stream: [string, string[]][] = await queue.redis.send('XRANGE', [queue.toKey('events'), '-', '+']);
  const events = stream.map(([, fields]) => array2obj(fields));
  const barrier = events.findIndex(e => e.event === 'paused');
  assert.ok(barrier >= 0, 'Missing pause before deletion');
  const added = events.slice(barrier).filter(e => e.event === 'added').map(e => e.jobId);
  assert.deepEqual(added.sort(), jobs.map(job => job.id).sort(), 'Unexpected subscription jobs after deletion');
  const results = jobs.map(job => verifyAttempts(job, events, phase));
  const delayed = await queue.getDelayed();
  assert.deepEqual(delayed.map(j => j.id).sort(), results.filter(j => j.state === 'delayed').map(j => j.id).sort());
  for (const job of delayed) {
    assert.equal(job.failedReason, 'Not found');
    results.find(j => j.id === job.id)!.reason = job.failedReason;
  }
  const failed = await queue.getFailed();
  for (const job of failed) assert.ok(results.some(j => j.id === job.id && j.state === 'failed'));
  assert.equal(await queue.getJobCountByTypes('waiting', 'active', 'prioritized', 'waiting-children'), 0);
  return { jobs: results, delayed: delayed.length, failed: failed.length };
}

export async function firstAttempt(queue: SubscriptionQueue, jobs: JobInfo[]) {
  await queue.resume();
  await pauseWhenIdle(queue);
  return report(queue, jobs, 'handoff');
}

export async function finish(queue: SubscriptionQueue, jobs: JobInfo[]) {
  assert.ok(await queue.isPaused(), 'Subscription queue resumed before handoff');
  await queue.resume();
  const deadline = performance.now() + 60_000;
  while (performance.now() < deadline) {
    if (await queue.getJobCountByTypes('waiting', 'active', 'prioritized', 'delayed') === 0) {
      return report(queue, jobs, 'terminal');
    }
    const delayed = await queue.getDelayed();
    for (const job of delayed) {
      assert.ok(jobs.some(j => j.id === job.id && j.scenario !== 'retained'));
      assert.equal(job.failedReason, 'Not found');
    }
    if (delayed.length) await queue.promoteJobs();
    await Bun.sleep(50);
  }
  throw new Error('Timed out waiting for terminal delete outcomes');
}
