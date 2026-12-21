import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { ohaMeasurement, smokeBatch, type OhaTrial } from '../oha.ts';
import { kinds, measuredRuns, printSummary, summarize, summaryJSON, type Measurement, type Runtime } from '../summarize.ts';

const warmups = { patient: 2000, search: 500, transaction: 200, bot: 200 };
const counts = { patient: 5000, search: 1500, transaction: 500, bot: 500 };
const latencyFields = ['p50Ms', 'p95Ms', 'p99Ms'] as const;

function measurement(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error('Expected a finite, nonnegative measurement');
  }
  return value;
}

interface RawSnapshot {
  [container: string]: {
    cpu_stats: { cpu_usage: { total_usage: number }; throttling_data: { periods: number; throttled_periods: number } };
    memory_stats: { usage: number; stats: { inactive_file?: number } };
  };
}

function counters(raw: { before: RawSnapshot; after: RawSnapshot; hostLoadBefore: number[] }) {
  const servers = Object.keys(raw.before).filter(name => name.endsWith('-server'));
  if (servers.length !== 1) throw new Error('Expected one server');
  const server = servers[0];
  const prefix = server.slice(0, -'server'.length);
  function snapshot(phase: RawSnapshot) {
    const total = (name: string) => ({ total_usage: measurement(phase[prefix + name].cpu_stats.cpu_usage.total_usage) });
    const { periods, throttled_periods } = phase[server].cpu_stats.throttling_data;
    return {
      'medbun-server': { cpu_stats: {
        cpu_usage: total('server'),
        throttling_data: { periods: measurement(periods), throttled_periods: measurement(throttled_periods) },
      } },
      'medbun-postgres-1': { cpu_stats: { cpu_usage: total('postgres-1') } },
      'medbun-redis-1': { cpu_stats: { cpu_usage: total('redis-1') } },
    };
  }
  const before = snapshot(raw.before);
  const after = snapshot(raw.after);
  for (const name of ['medbun-server', 'medbun-postgres-1', 'medbun-redis-1'] as const) {
    const delta = after[name].cpu_stats.cpu_usage.total_usage - before[name].cpu_stats.cpu_usage.total_usage;
    if (delta < 0 || (name === 'medbun-server' && delta === 0)) throw new Error(`Invalid ${name} CPU counters`);
  }
  const start = before['medbun-server'].cpu_stats.throttling_data;
  const end = after['medbun-server'].cpu_stats.throttling_data;
  const throttled = end.throttled_periods - start.throttled_periods;
  if (throttled < 0 || throttled > end.periods - start.periods) throw new Error('Invalid server throttling counters');

  const memory = raw.after[server].memory_stats;
  const usage = measurement(memory.usage);
  const inactive = measurement(memory.stats.inactive_file === undefined ? 0 : memory.stats.inactive_file);
  if (usage <= inactive) throw new Error('Expected a positive server working set');
  const memory_stats = { usage, stats: { inactive_file: inactive } };
  return {
    hostLoadBefore: [measurement(raw.hostLoadBefore[0])],
    before,
    after: { ...after, 'medbun-server': { ...after['medbun-server'], memory_stats } },
  };
}

interface RawBatch extends Omit<Measurement, 'resources'> {
  oha?: unknown;
  warmup?: unknown;
  label: string;
  concurrency: number;
  maxMs: number;
  errors: unknown[];
  resources: Parameters<typeof counters>[0];
}

async function validateSamples(path: string, { resources, ...batch }: RawBatch) {
  const { samples, ...client }: { samples: { ok: boolean; ms: number }[] } & Record<string, unknown> = await Bun.file(path).json();
  if (!Bun.deepEquals(client, batch, true) || !Array.isArray(batch.errors) || batch.errors.length) {
    throw new Error(`${path} differs from the measured batch or includes errors`);
  }
  if (!Array.isArray(samples) || samples.length !== batch.requests || samples.some(s => s.ok !== true)) {
    throw new Error(`${path} includes failed or missing samples`);
  }
  const times = samples.map(s => measurement(s.ms)).sort((a, b) => a - b);
  if (times.at(-1) !== batch.maxMs || batch.maxMs > batch.elapsedMs) throw new Error(`${path} has inconsistent maximum latency`);
  for (const key of latencyFields) {
    const percentile = Number(key.slice(1, 3));
    if (times[Math.ceil(times.length * percentile / 100) - 1] !== batch[key]) throw new Error(`${path} has an incorrect ${key}`);
  }
}

interface Trial {
  oha?: OhaTrial;
  readiness: {
    runtime: Runtime;
    engine: string;
    health: { version: string; ok: boolean; redis: boolean; postgres: boolean };
  };
  workloads: RawBatch[];
}

export async function readTrial(directory: string, label: string, runtime: Runtime, check: boolean, oha?: OhaTrial) {
  const data: Trial = await Bun.file(`${directory}/${label}-resources.json`).json();
  if (!Bun.deepEquals(data.oha, oha, true)) throw new Error('Unexpected benchmark configuration for ' + label);
  const { health } = data.readiness;
  const { version } = health;
  if (data.readiness.runtime !== runtime || typeof version !== 'string' || !/^\d+\.\d+\.\d+-[a-f0-9]{7,40}$/.test(version)) {
    throw new Error(`${label} has an invalid runtime or version`);
  }
  if (health.ok !== true || health.postgres !== true || health.redis !== true) throw new Error(`${label} failed readiness`);
  let engine = data.readiness.engine;
  if (!check) {
    engine = (await Bun.file(`${directory}/${runtime}-native.json`).json()).runtime;
    const state = await Bun.file(`${directory}/${label}-exit.json`).json();
    if (state.ExitCode !== 0 || state.OOMKilled !== false) throw new Error(`${label} did not exit cleanly`);
  }
  const pattern = runtime === 'bun' ? /^Bun \d+\.\d+\.\d+$/ : /^Node \d+\.\d+\.\d+$/;
  if (typeof engine !== 'string' || !pattern.test(engine)) throw new Error(`${label} has an invalid engine version`);

  if (!Array.isArray(data.workloads) || data.workloads.length !== kinds.length) throw new Error(`Incomplete trial ${label}`);
  const workloads = [];
  for (const [index, kind] of kinds.entries()) {
    const row = data.workloads[index];
    const count = oha?.smoke ? smokeBatch.measure : counts[kind];
    if (row.kind !== kind || row.label !== label || row.requests !== count || row.successes !== count ||
        row.failures !== 0 || row.concurrency !== 16) {
      throw new Error(`Expected ${label} ${kind} with ${count} validated requests and 16 clients`);
    }
    const elapsedMs = measurement(row.elapsedMs);
    const [p50Ms, p95Ms, p99Ms] = latencyFields.map(field => measurement(row[field]));
    if (!(0 < p50Ms && p50Ms <= p95Ms && p95Ms <= p99Ms && p99Ms <= elapsedMs) || row.successRps !== count * 1000 / elapsedMs) {
      throw new Error(`Inconsistent timing for ${label} ${kind}`);
    }
    const common = {
      label, clientCpu: {user: measurement(row.clientCpu.user), system: measurement(row.clientCpu.system)},
      resources: counters(row.resources),
    };
    if (oha) {
      const batch = ohaMeasurement(kind, count, row.oha);
      const warmup = ohaMeasurement(kind, oha.smoke ? smokeBatch.warm : warmups[kind], row.warmup);
      if (batch.elapsedMs !== elapsedMs || batch.p50Ms !== p50Ms || batch.p95Ms !== p95Ms || batch.p99Ms !== p99Ms) {
        throw new Error('Mismatched oha timings for ' + label);
      }
      workloads.push({ ...common, ...batch, warmup: warmup.oha });
      continue;
    }
    if (!check) await validateSamples(`${directory}/${label}-${kind}.json`, row);
    workloads.push({
      ...common, kind, requests: count, successes: count, failures: 0, concurrency: 16,
      elapsedMs, successRps: row.successRps, p50Ms, p95Ms, p99Ms,
    });
  }
  const clean = { ...(oha && {oha}), readiness: { runtime, engine, health: { ok: true, postgres: true, redis: true, version } }, workloads };
  if (check && !Bun.deepEquals(clean, data, true)) throw new Error(`${label} contains unexpected data`);
  return clean;
}

export async function readComparison(directory: string, check: boolean) {
  const trials = [];
  const versions = new Set<string>();
  const engines = new Set<string>();
  for (const { label, runtime } of measuredRuns()) {
    const data = await readTrial(directory, label, runtime, check);
    versions.add(data.readiness.health.version);
    engines.add(data.readiness.engine);
    trials.push({ label, runtime, data, workloads: data.workloads });
  }
  if (versions.size !== 1 || engines.size !== 2) throw new Error('Measured images used inconsistent Medplum or runtime versions');
  return { trials, summary: summarize(trials) };
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  const check = args.includes('--check');
  const output = args.findLast(arg => arg !== '--check');
  if (args.length !== 2 || !output || args.some(arg => arg.startsWith('-') && arg !== '--check')) {
    throw new Error('Use ARTIFACTS OUTPUT to export or --check OUTPUT to verify');
  }
  if (!check && existsSync(output) && readdirSync(output).length) throw new Error('Export requires an empty or new directory');
  const { trials, summary } = await readComparison(check ? output : args[0], check);
  const path = `${output}/summary.json`;
  const json = summaryJSON(summary);
  if (check) {
    if (await Bun.file(path).text() !== json) throw new Error('Published summary differs from its measured counters');
  } else {
    mkdirSync(output, { recursive: true });
    for (const { label, data } of trials) {
      await Bun.write(`${output}/${label}-resources.json`, JSON.stringify(data, null, 2) + '\n');
    }
    await Bun.write(path, json);
  }
  printSummary(summary);
}
