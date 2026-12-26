import { expect, test } from 'bun:test';
import { type JobInfo, verifyAttempts } from './expunge-queue.ts';

const job: JobInfo = { id: '1', scenario: 'expunged', documentId: 'doc', subscriptionId: 'sub', versionId: 'v1' };
const active = { jobId: job.id, event: 'active' };
const delayed = { jobId: job.id, event: 'delayed' };
const completed = { jobId: job.id, event: 'completed' };
const failed = { jobId: job.id, event: 'failed', failedReason: 'Not found' };

test('a delayed delete has neither completed delivery nor exhausted its retries', () => {
  expect(verifyAttempts(job, [active, delayed], 'handoff')).toMatchObject({ attempts: 1, state: 'delayed' });
  const backingOff = Array(8).fill([active, delayed]).flat();
  expect(() => verifyAttempts(job, backingOff, 'terminal')).toThrow();
  expect(() => verifyAttempts(job, [active, failed], 'terminal')).toThrow();
  expect(() => verifyAttempts(job, [active, completed], 'handoff')).toThrow();
});

test('an expunged version requires 19 attempts and a terminal missing-version failure', () => {
  const attempts = [...Array(18).fill([active, delayed]).flat(), active];
  expect(verifyAttempts(job, [...attempts, failed], 'terminal')).toMatchObject({ attempts: 19, state: 'failed' });
  for (const event of [completed, { ...failed, failedReason: 'Bot error' }, { ...failed, jobId: '2' }]) {
    expect(() => verifyAttempts(job, [...attempts, event], 'terminal')).toThrow();
  }
});

test('one retry recovers only the transient read, even with interleaved subscription jobs', () => {
  const transient = { ...job, scenario: 'transient' } as const;
  const retained = { ...job, scenario: 'retained', id: '2' } as const;
  const trace = [active, { ...active, jobId: '2' }, delayed, { ...completed, jobId: '2' }, active, completed];
  expect(verifyAttempts(transient, trace, 'terminal')).toMatchObject({ attempts: 2, state: 'completed' });
  expect(verifyAttempts(retained, trace, 'terminal')).toMatchObject({ attempts: 1, state: 'completed' });
  expect(() => verifyAttempts(transient, [active, completed], 'terminal')).toThrow();
  expect(() => verifyAttempts(transient, [...trace, active, completed], 'terminal')).toThrow();
  expect(() => verifyAttempts(transient, [active, active, delayed, completed], 'terminal')).toThrow();
});
