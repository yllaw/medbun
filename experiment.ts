import { loadavg } from 'node:os';
import { smokeBatch, type OhaTrial } from './oha.ts';
import { run } from './release.ts';
import { ARTIFACTS, SERVER, PG, REDIS, prepare, sql, start, stop, restore, client, RUNTIMES, type Runtime } from './prototype.ts';

type Container = typeof SERVER | typeof PG | typeof REDIS;
interface Snapshot {
  cpu_stats: { cpu_usage: { total_usage: number } };
  memory_stats: { usage: number; stats: { inactive_file?: number } };
}
let docker: { socket: string; version: string } | undefined;

export async function stats(name: Container): Promise<Snapshot> {
  if (!docker) {
    const endpoint = run(['docker', 'context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']);
    if (!endpoint.startsWith('unix://')) throw new Error('The local experiment requires a Unix Docker socket');
    docker = {socket: endpoint.slice(7), version: run(['docker', 'version', '--format', '{{.Server.APIVersion}}'])};
  }
  const url = `http://localhost/v${docker.version}/containers/${name}/stats?stream=false&one-shot=true`;
  const response = await fetch(url, {unix: docker.socket, signal: AbortSignal.timeout(20_000)});
  if (!response.ok) throw new Error(`Docker stats for ${name}: ${response.status}`);
  return await response.json() as Snapshot;
}

async function snapshots() {
  const result: Record<string, Snapshot> = {};
  for (const container of [SERVER, PG, REDIS] as const) result[container] = await stats(container);
  return result;
}

function databaseStats() {
  return JSON.parse(sql(`SELECT json_build_object(
    'calls', coalesce(sum(calls),0), 'execMs', coalesce(sum(total_exec_time),0),
    'rows', coalesce(sum(rows),0), 'sharedHits', coalesce(sum(shared_blks_hit),0),
    'sharedReads', coalesce(sum(shared_blks_read),0), 'tempReads', coalesce(sum(temp_blks_read),0),
    'tempWrites', coalesce(sum(temp_blks_written),0)) FROM pg_stat_statements`, 'medplum'));
}

const workloads = [
  {kind: 'patient', warm: 2000, measure: 5000, pilot: 1500, profile: 1500},
  {kind: 'search', warm: 500, measure: 1500, pilot: 500, profile: 500},
  {kind: 'transaction', warm: 200, measure: 500, pilot: 150, profile: 150},
  {kind: 'bot', warm: 200, measure: 500, pilot: 100, profile: 0},
] as const;

export async function trial(engine: Runtime, label: string, mode: 'measure' | 'pilot' | 'profile',
  oha?: OhaTrial) {
  restore();
  try {
    const readiness = await start(engine, '0.5', {profile: mode === 'profile', image: oha?.image});
    if (oha && run(['docker', 'inspect', '--format', '{{.Config.Image}}', SERVER]) !== oha.image) {
      throw new Error('Unexpected image for ' + label);
    }
    const results = [];
    for (const workload of workloads) {
      if (!workload[mode]) continue;
      const kind = workload.kind;
      const batch = oha?.smoke ? smokeBatch : workload;
      const send = (count: number, name: string) => oha
        ? client('oha.ts', kind, String(count))
        : client('bench.ts', kind, String(count), '16', name);
      const warmup = await send(batch.warm, label + '-warm');
      sql('SELECT pg_stat_statements_reset()', 'medplum');
      const before = await snapshots();
      const hostLoadBefore = loadavg();
      const output = await send(oha ? batch.measure : workload[mode], label);
      const after = await snapshots();
      const database = databaseStats();
      const result = JSON.parse(output);
      if (oha) Object.assign(result, {label, warmup: JSON.parse(warmup).oha});
      result.resources = {before, after, database, hostLoadBefore, hostLoadAfter: loadavg()};
      results.push(result);
      const {successRps, p50Ms, p95Ms, failures} = result;
      console.log(JSON.stringify({label, kind, successRps, p50Ms, p95Ms, failures}));
      await Bun.write(`${ARTIFACTS}/${label}-resources.json`, JSON.stringify({readiness, workloads: results, oha}, null, 2));
    }
  } finally {
    stop(label);
  }
}

if (import.meta.main) {
  const mode = Bun.argv[2];
  prepare();
  if (mode === 'measure') {
    for (let pair = 1; pair <= 5; pair++) {
      const order = pair % 2 ? RUNTIMES : [...RUNTIMES].reverse();
      for (const engine of order) await trial(engine, `run${pair}-${engine}`, mode);
    }
  } else if (mode === 'pilot' || mode === 'profile') {
    for (const engine of RUNTIMES) await trial(engine, `${mode}-${engine}`, mode);
  } else throw new Error('Expected pilot, profile, or measure');
}
