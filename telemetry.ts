import { rmSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { stats } from './experiment.ts';
import { ARTIFACTS, NETWORK, SERVER, PG, REDIS, RUNTIMES, mounts, prepare, restore, start, stop, client,
  sql, runtime, type Runtime } from './prototype.ts';
import { IMAGE, run } from './release.ts';
import type { TelemetryReport } from './otel-collector.ts';
import { verify } from './verify_telemetry.ts';

const collector = 'medbun-collector';

export async function withCollector(label: string, traceId: string, task: (read: () => Promise<TelemetryReport>) => Promise<void>) {
  const path = `${ARTIFACTS}/${label}-telemetry.json`;
  rmSync(path, {force: true});
  run(['docker', 'run', '--detach', '--name', collector, '--network', NETWORK, '--network-alias', 'collector',
    '--cpus', '0.5', '--memory', '256m', ...mounts, '--env', `PROBE_TRACE_ID=${traceId}`,
    '--entrypoint', 'bun', IMAGE, '/prototype/otel-collector.ts', label]);
  try {
    for (let attempt = 0; !await Bun.file(path).exists(); attempt++) {
      if (attempt >= 100) throw new Error('Collector did not start');
      await Bun.sleep(100);
    }
    await task(() => Bun.file(path).json());
  } finally {
    run(['docker', 'stop', '--time', '5', collector]);
    run(['docker', 'rm', collector]);
  }
}

async function sample(started: number) {
  const seconds = Number(((performance.now() - started) / 1000).toFixed(2));
  async function usage(name: typeof SERVER | typeof PG | typeof REDIS) {
    const data = await stats(name);
    const {usage, stats: memory} = data.memory_stats;
    return {workingSetBytes: usage - (memory.inactive_file ?? 0), cpuNs: data.cpu_stats.cpu_usage.total_usage};
  }
  return {seconds, server: await usage(SERVER), postgres: await usage(PG), redis: await usage(REDIS)};
}

async function soak(engine: Runtime, seconds: number, clients: number) {
  const label = `soak-${engine}`;
  const path = `${ARTIFACTS}/${label}-resources.json`;
  const observations = () => Number(sql('SELECT count(*) FROM "Observation"', 'medplum'));
  const before = observations();
  const samples: Awaited<ReturnType<typeof sample>>[] = [];
  const begin = performance.now();
  async function record() {
    samples.push(await sample(begin));
    await Bun.write(path, JSON.stringify(samples, null, 2));
    console.log(label, samples.at(-1));
  }
  const task = client('soak.ts', engine, String(seconds), String(clients));
  let done = false;
  const settled = task.then(() => { done = true; }, () => { done = true; });
  try {
    do {
      await record();
      await Promise.race([settled, new Promise<void>(resolve => setTimeout(resolve, 30_000).unref())]);
    } while (!done);
  } finally {
    await settled;
  }
  const summary = JSON.parse(await task);
  await record();
  const writes = 3 * summary.byKind.transaction.successes;
  const actual = observations() - before;
  if (!summary.passed || actual !== writes) throw new Error(`${engine} expected ${writes} new Observations, found ${actual}`);
  console.log(`${engine}: ${summary.successes} validated requests, ${writes} persisted Observations`);
}

async function trial(engine: Runtime, seconds: number, clients: number) {
  restore();
  const traceId = crypto.getRandomValues(new Uint8Array(16)).toHex();
  const parent = crypto.getRandomValues(new Uint8Array(8)).toHex();
  const label = seconds ? `soak-${engine}` : `telemetry-${engine}`;
  await withCollector(seconds ? label : engine, traceId, async read => {
    try {
      await start(engine, '1', {telemetry: true});
      await client('trace-probe.ts', `00-${traceId}-${parent}-01`);
      if (seconds) await soak(engine, seconds, clients);
      else {
        for (const kind of ['patient', 'search', 'transaction', 'bot']) {
          console.log(await client('bench.ts', kind, '30', '4', label));
        }
      }
      const deadline = performance.now() + 75_000;
      while (performance.now() < deadline && !(await read()).metricRequests) await Bun.sleep(1000);
      await Bun.sleep(3000);
    } finally {
      stop(label);
    }
    const report = await read();
    console.log(report.scopes, report.metricRequests, report.probe.length);
    verify(report, parent, await Bun.file(`${ARTIFACTS}/${label}-exit.json`).json());
  });
}

if (import.meta.main) {
  const {values} = parseArgs({options: {
    runtime: {type: 'string'}, 'soak-seconds': {type: 'string'}, clients: {type: 'string'},
  }});
  const seconds = Number(values['soak-seconds'] ?? 0);
  const clients = Number(values.clients ?? 4);
  if (!Number.isInteger(seconds) || (seconds && (seconds < 60 || seconds > 3600))
      || !Number.isInteger(clients) || clients < 1 || clients > 16) {
    throw new Error('Use 60 to 3600 seconds for a sustained run and 1 to 16 clients');
  }
  prepare();
  for (const engine of values.runtime ? [runtime(values.runtime)] : RUNTIMES) await trial(engine, seconds, clients);
}
