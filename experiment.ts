import assert from 'node:assert/strict';
import { loadavg } from 'node:os';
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
    'tokenFunctionCalls', coalesce(sum(calls) FILTER (WHERE query LIKE 'SELECT %||array_to_string(%'),0),
    'indexes', coalesce(sum(calls) FILTER (WHERE query ILIKE 'CREATE INDEX%'),0),
    'observations', coalesce(sum(calls) FILTER (WHERE query LIKE 'INSERT INTO "Observation" %'),0),
    'history', coalesce(sum(calls) FILTER (WHERE query LIKE 'INSERT INTO "Observation_History" %'),0),
    'refs', coalesce(sum(calls) FILTER (WHERE query LIKE 'INSERT INTO "Observation_References" %'),0),
    'patientReads', coalesce(sum(calls) FILTER (WHERE query LIKE 'SELECT "Patient"."content"%'),0),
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

function observations() {
  return Number(sql('SELECT count(*) FROM "Observation"', 'medplum'));
}

export async function trial(engine: Runtime, label: string, mode: 'measure' | 'pilot' | 'profile' | 'writes') {
  restore();
  assert.equal(sql('SELECT "version", "dataVersion", "firstBoot" FROM "DatabaseMigration" WHERE id = 1', 'medplum'), '123|60|f');
  try {
    const readiness = await start(engine, '0.5', {profile: mode === 'profile' || mode === 'writes'});
    const results = [];
    for (const workload of workloads) {
      const count = mode === 'writes' ? (workload.kind === 'transaction' ? 1000 : 0) : workload[mode];
      if (!count) continue;
      const kind = workload.kind;
      await client('bench.ts', kind, String(workload.warm), '16', label + '-warm');
      const initial = kind === 'transaction' ? observations() : 0;
      sql('SELECT pg_stat_statements_reset()', 'medplum');
      const before = await snapshots();
      const hostLoadBefore = loadavg();
      const windowStart = Date.now();
      const output = await client('bench.ts', kind, String(count), '16', label);
      const windowEnd = Date.now();
      const after = await snapshots();
      const database = databaseStats();
      const result = JSON.parse(output);
      assert.equal(result.successes, count);
      assert.equal(result.failures, 0);
      if (kind === 'transaction') {
        result.persisted = observations() - initial;
        assert.equal(result.persisted, 3 * count);
      }
      result.resources = {before, after, database, windowStart, windowEnd, hostLoadBefore, hostLoadAfter: loadavg()};
      results.push(result);
      const {successRps, p50Ms, p95Ms, failures} = result;
      console.log(JSON.stringify({label, kind, successRps, p50Ms, p95Ms, failures}));
      await Bun.write(`${ARTIFACTS}/${label}-resources.json`, JSON.stringify({readiness, workloads: results}, null, 2));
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
