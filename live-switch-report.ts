import { summarize } from './metrics.ts';

export type Mode = 'running' | 'paused';
export type Request = { operation: string; at: number; ms: number; error?: string };
export type Attempt = { worker: string; status: string; at: number };
export type SlowJob = { marker: string; seconds: number; attempts: Attempt[] };
export type Leg = {
  from: string; to: string; steps: Record<string, number>; markers: string[];
  paused?: { seconds: number; queues: string[]; backlog: number };
  stops: { worker: string; seconds: number; exitCode: number; oomKilled: boolean }[];
};
export type Finished = {
  requests: Request[];
  slowJobs: SlowJob[];
  patients: { verifiedWrites: number; ambiguousFound: number; ambiguousAbsent: number } | { error: string };
  jobs: { completed: number; lost: number; duplicated: number; workers: Record<string, number> };
  unfinished: Record<string, Record<string, number>>;
};

const round = (value: number) => Math.round(value * 10) / 10;
const toSeconds = (ms: number) => round(ms / 1000);

export function summarizeTraffic(requests: Request[], from: number, to: number) {
  const finished = requests.map(r => ({ ...r, end: r.at + r.ms })).filter(r => r.end >= from && r.end <= to)
    .sort((a, b) => a.end - b.end);
  const operations: Record<string, number> = {};
  for (const { operation } of finished) operations[operation] = (operations[operation] ?? 0) + 1;
  let previous = from;
  let longestGap = { ms: 0, at: from };
  for (const end of [...finished.filter(r => !r.error).map(r => r.end), to]) {
    if (end - previous > longestGap.ms) longestGap = { ms: end - previous, at: previous };
    previous = end;
  }
  const { requests: count, failures, successRps, p50Ms, p99Ms, maxMs } = summarize(
    finished.map(r => ({ ms: r.ms, ok: !r.error })), to - from);
  return { requests: count, failures, operations, successRps: round(successRps), p50Ms: round(p50Ms), p99Ms: round(p99Ms),
    longestGap: { ms: round(longestGap.ms), at: toSeconds(longestGap.at) },
    slowest: { operation: finished.find(r => r.ms === maxMs)?.operation, ms: round(maxMs) } };
}

function legProblems(mode: Mode, { from, stops }: Leg, slowJobs: SlowJob[]) {
  const problems: string[] = [];
  for (const { worker, exitCode, oomKilled } of stops) {
    if (oomKilled) problems.push(`${worker} ran out of memory`);
    if (mode === 'paused' && exitCode !== 0) problems.push(`${worker} exited ${exitCode} with the queues paused`);
  }
  for (const { seconds, attempts } of slowJobs) {
    const job = `A ${seconds} s job started before stopping ${from}`;
    if (!attempts.some(attempt => attempt.status === 'completed')) problems.push(`${job} never completed`);
    else if (mode === 'paused' && attempts.length > 1) problems.push(`${job} ran ${attempts.length} times with the queues paused`);
  }
  return problems;
}

export function buildReport(mode: Mode, legs: Leg[], finished: Finished) {
  const { patients, jobs, unfinished } = finished;
  const start = Math.min(...finished.requests.map(r => r.at));
  const requests = finished.requests.map(r => ({ ...r, at: r.at - start }));
  const end = Math.max(...requests.map(r => r.at + r.ms));
  const failures = requests.filter(r => r.error).map(r => ({ ...r, at: toSeconds(r.at), ms: round(r.ms) }));
  const problems: string[] = [];
  if (failures.length) problems.push(`${failures.length} requests failed`);
  if ('error' in patients) problems.push(patients.error);
  else if (!patients.verifiedWrites) problems.push('No Patient was acknowledged');
  if (jobs.lost) problems.push(`${jobs.lost} jobs lost`);
  if (jobs.duplicated) problems.push(`${jobs.duplicated} jobs duplicated`);
  for (const [queue, counts] of Object.entries(unfinished)) problems.push(`${queue} still holds ${JSON.stringify(counts)}`);

  const replacements = legs.map(leg => {
    const { markers, steps, ...rest } = leg;
    const slowJobs = finished.slowJobs.filter(job => markers.includes(job.marker));
    problems.push(...legProblems(mode, leg, slowJobs));
    return {
      ...rest,
      steps: Object.fromEntries(Object.entries(steps).map(([step, time]) => [step, toSeconds(time - start)])),
      traffic: summarizeTraffic(requests, steps.started - start, steps.finished ? steps.finished - start : end),
      slowJobs: slowJobs.map(job => ({
        seconds: job.seconds, attempts: job.attempts.map(attempt => ({ ...attempt, at: toSeconds(attempt.at - start) })),
      })),
    };
  });
  return { mode, problems, traffic: summarizeTraffic(requests, 0, end), failures, patients, jobs, unfinished, legs: replacements };
}
