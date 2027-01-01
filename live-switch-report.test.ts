import { expect, test } from 'bun:test';
import { buildReport, type Finished, type Leg, type Mode, summarizeTraffic } from './live-switch-report.ts';

const requests = [0, 100, 200, 900].map(at => ({ operation: 'read', at, ms: 10 }));
const leg: Leg = {
  from: 'node', to: 'bun', steps: { started: 0, finished: 1000 }, markers: ['slow'],
  stops: [{ worker: 'node-a', seconds: 1, exitCode: 0, oomKilled: false }],
};
const once = { marker: 'slow', seconds: 75, attempts: [{ worker: 'node-a', status: 'completed', at: 0 }] };
const rerun = { ...once, attempts: [
  { worker: 'node-a', status: 'in-progress', at: 0 }, { worker: 'bun-a', status: 'completed', at: 500 },
] };
const passed: Finished = {
  requests, slowJobs: [once], unfinished: {},
  patients: { verifiedWrites: 1, ambiguousFound: 0, ambiguousAbsent: 0 },
  jobs: { completed: 1, lost: 0, duplicated: 0, workers: { 'node-a': 1 } },
};
const problems = (mode: Mode, finished: Partial<Finished> = {}, change: Partial<Leg> = {}) =>
  buildReport(mode, [{ ...leg, ...change }], { ...passed, ...finished }).problems;

test('failed responses extend the gap between successes, up to the end of the window', () => {
  const failed = requests.map(r => r.at === 200 ? { ...r, error: 'HTTP 503' } : r);
  expect(summarizeTraffic(failed, 0, 1000)).toMatchObject({ requests: 4, failures: 1, longestGap: { ms: 800, at: 0.1 } });
  expect(summarizeTraffic(requests, 0, 2000)).toMatchObject({ failures: 0, longestGap: { ms: 1090, at: 0.9 } });
  expect(summarizeTraffic(requests, 50, 250)).toMatchObject({ requests: 2 });
});

test('a job may run again while the queues keep running, but never with them paused', () => {
  const killed = { stops: [{ ...leg.stops[0], exitCode: 137 }] };
  expect(problems('running', { slowJobs: [rerun] }, killed)).toEqual([]);
  expect(problems('paused')).toEqual([]);
  expect(problems('paused', { slowJobs: [rerun] }, killed)).toEqual([
    'node-a exited 137 with the queues paused', 'A 75 s job started before stopping node ran 2 times with the queues paused',
  ]);
});

test('request failures, lost work, leftovers and memory kills fail either mode', () => {
  const [first, ...rest] = requests;
  const unfinishedJob = { ...once, attempts: [{ ...once.attempts[0], status: 'in-progress' }] };
  for (const mode of ['running', 'paused'] as const) {
    for (const finished of [
      { requests: [{ ...first, error: 'HTTP 503' }, ...rest] }, { slowJobs: [unfinishedJob] },
      { patients: { error: 'Missing acknowledged Patient' } }, { patients: { verifiedWrites: 0, ambiguousFound: 0, ambiguousAbsent: 0 } },
      { jobs: { ...passed.jobs, lost: 1 } }, { jobs: { ...passed.jobs, duplicated: 1 } }, { unfinished: { SubscriptionQueue: { failed: 1 } } },
    ]) expect(problems(mode, finished)).toHaveLength(1);
    expect(problems(mode, {}, { stops: [{ ...leg.stops[0], oomKilled: true }] })).toEqual(['node-a ran out of memory']);
  }
});
