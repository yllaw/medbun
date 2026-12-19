import { existsSync } from 'node:fs';

export const kinds = ['patient', 'search', 'transaction', 'bot'] as const;
export type Kind = typeof kinds[number];
export type Runtime = 'node' | 'bun';

export function* measuredRuns() {
  for (const runtime of ['node', 'bun'] as const) {
    for (let pair = 1; pair <= 5; pair++) yield { runtime, label: `run${pair}-${runtime}` };
  }
}

interface CPU {
  cpu_usage: { total_usage: number };
}
interface Snapshot {
  'medbun-server': {
    cpu_stats: CPU & { throttling_data: { periods: number; throttled_periods: number } };
  };
  'medbun-postgres-1': { cpu_stats: CPU };
  'medbun-redis-1': { cpu_stats: CPU };
}
export interface Measurement {
  kind: Kind;
  requests: number;
  successes: number;
  failures: number;
  elapsedMs: number;
  successRps: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  clientCpu: { user: number; system: number };
  resources: {
    before: Snapshot;
    after: Snapshot & {
      'medbun-server': { memory_stats: { usage: number; stats: { inactive_file?: number } } };
    };
    hostLoadBefore: number[];
  };
}

function distribution(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  return { median, min: sorted[0], max: sorted[sorted.length - 1], values };
}

function statistics(samples: Measurement[]) {
  const metric = (measure: (sample: Measurement) => number) => distribution(samples.map(measure));
  const elapsed = (sample: Measurement) => sample.elapsedMs / 1000;
  function cpuSeconds({ resources: { before, after } }: Measurement, service: keyof Snapshot) {
    return (after[service].cpu_stats.cpu_usage.total_usage - before[service].cpu_stats.cpu_usage.total_usage) / 1e9;
  }
  return {
    runs: samples.length,
    successRps: metric(s => s.successRps),
    p50Ms: metric(s => s.p50Ms),
    p95Ms: metric(s => s.p95Ms),
    p99Ms: metric(s => s.p99Ms),
    serverCpuMsPerRequest: metric(s => cpuSeconds(s, 'medbun-server') * 1000 / s.successes),
    serverWorkingSetMiB: metric(s => {
      const memory = s.resources.after['medbun-server'].memory_stats;
      return (memory.usage - (memory.stats.inactive_file ?? 0)) / 1048576;
    }),
    serverCores: metric(s => cpuSeconds(s, 'medbun-server') / elapsed(s)),
    clientCores: metric(s => (s.clientCpu.user + s.clientCpu.system) / 1e6 / elapsed(s)),
    databaseCores: metric(s => cpuSeconds(s, 'medbun-postgres-1') / elapsed(s)),
    redisCores: metric(s => cpuSeconds(s, 'medbun-redis-1') / elapsed(s)),
    throttledPeriodShare: metric(({ resources: { before, after } }) => {
      const first = before['medbun-server'].cpu_stats.throttling_data;
      const last = after['medbun-server'].cpu_stats.throttling_data;
      const periods = last.periods - first.periods;
      return periods ? (last.throttled_periods - first.throttled_periods) / periods : 0;
    }),
  };
}

type Stats = ReturnType<typeof statistics>;
export type Comparison = Record<Runtime, Stats> & { bunThroughputChangePercent: number };
export type Rows = Record<Kind, Comparison>;

export function summarize(trials: { runtime: Runtime; workloads: Measurement[] }[]) {
  const workloads: Record<string, Partial<Comparison>> = {};
  let requests = 0;
  let failures = 0;
  const hostLoads: number[] = [];
  for (const kind of kinds) {
    const row: Partial<Comparison> = {};
    for (const runtime of ['node', 'bun'] as const) {
      const samples = trials.filter(t => t.runtime === runtime).flatMap(t => t.workloads).filter(s => s.kind === kind);
      if (!samples.length) continue;
      row[runtime] = statistics(samples);
      for (const sample of samples) {
        requests += sample.requests;
        failures += sample.failures;
        hostLoads.push(sample.resources.hostLoadBefore[0]);
      }
    }
    if (row.bun && row.node) {
      row.bunThroughputChangePercent = (row.bun.successRps.median / row.node.successRps.median - 1) * 100;
    }
    workloads[kind] = row;
  }
  return { workloads, requests, failures, hostLoads };
}

export function summaryJSON(summary: ReturnType<typeof summarize>) {
  const counts = new Set(['runs', 'requests', 'failures']);
  return JSON.stringify(summary, (key, value: unknown) =>
    typeof value === 'number' && Number.isInteger(value) && !counts.has(key)
      ? JSON.rawJSON(value.toFixed(1)) : value, 2);
}

export function signed(value: number) {
  return (value >= 0 ? '+' : '') + value.toFixed(1);
}

export function printSummary(summary: ReturnType<typeof summarize>) {
  console.log('| Workload | Node requests/s, median [range] | Bun requests/s, median [range] | Bun change | Node / Bun p95 ms |');
  console.log('|---|---:|---:|---:|---:|');
  for (const [kind, row] of Object.entries(summary.workloads)) {
    if (!row.bun || !row.node || row.bunThroughputChangePercent === undefined) continue;
    const cells = [row.node, row.bun].map(({ successRps: d }) =>
      `${d.median.toFixed(1)} [${d.min.toFixed(1)}–${d.max.toFixed(1)}]`);
    const p95 = [row.node, row.bun].map(r => r.p95Ms.median.toFixed(1)).join(' / ');
    console.log(`| ${kind} | ${cells.join(' | ')} | ${signed(row.bunThroughputChangePercent)}% | ${p95} |`);
  }
  console.log(`Validated requests: ${summary.requests}; failures: ${summary.failures}`);
}

if (import.meta.main) {
  const directory = Bun.argv[2] ?? `${import.meta.dir}/artifacts`;
  if (!existsSync(directory)) throw new Error(`Missing directory ${directory}`);
  const trials = [];
  for (const { runtime, label } of measuredRuns()) {
    const file = Bun.file(`${directory}/${label}-resources.json`);
    if (await file.exists()) {
      const { workloads }: { workloads: Measurement[] } = await file.json();
      trials.push({ runtime, workloads });
    }
  }
  const summary = summarize(trials);
  await Bun.write(`${directory}/summary.json`, summaryJSON(summary));
  printSummary(summary);
}
