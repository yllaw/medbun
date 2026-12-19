import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { checkServerVersion, IMAGE, NODE_IMAGE, ROOT, run } from './release.ts';

export const ARTIFACTS = join(ROOT, 'artifacts');
const binary = join(ROOT, 'binary-storage');
export const IMAGES = { node: NODE_IMAGE, bun: IMAGE };
export type Runtime = keyof typeof IMAGES;
export const RUNTIMES = ['node', 'bun'] as const;
export const SERVER = 'medbun-server';
export const PG = 'medbun-postgres-1';
export const REDIS = 'medbun-redis-1';
export const NETWORK = 'medbun-isolated';
export const mounts = [
  '--mount', `type=bind,src=${ROOT},dst=/prototype,readonly`,
  '--mount', `type=bind,src=${ARTIFACTS},dst=/artifacts`,
];

export function runtime(value: string): Runtime {
  if (value !== 'bun' && value !== 'node') throw new Error('Expected bun or node');
  return value;
}

export function prepare() {
  for (const path of [ARTIFACTS, binary]) {
    mkdirSync(path, {recursive: true});
    chmodSync(path, 0o777);
  }
}

export function sql(query: string, database = 'postgres') {
  return run(['docker', 'exec', PG, 'psql', '-U', 'prototype', '-d', database, '-At', '-v', 'ON_ERROR_STOP=1', '-c', query]);
}

export function stop(label = 'last') {
  if (!run(['docker', 'ps', '-aq', '--filter', `name=^/${SERVER}$`])) return;
  run(['docker', 'stop', '--time', '35', SERVER]);
  const logs = Bun.spawnSync(['docker', 'logs', SERVER]);
  writeFileSync(join(ARTIFACTS, label + '-server.log'), Buffer.concat([logs.stdout, logs.stderr]));
  writeFileSync(join(ARTIFACTS, label + '-exit.json'), run(['docker', 'inspect', '--format', '{{json .State}}', SERVER]));
  run(['docker', 'rm', SERVER]);
}

export function entrypoint(image: string): string[] {
  return JSON.parse(run(['docker', 'image', 'inspect', '--format', '{{json .Config.Entrypoint}}', image]));
}

export async function start(engine: Runtime, cpus = '0.5', options: {profile?: boolean; telemetry?: boolean} = {}) {
  const image = IMAGES[engine];
  const args = ['docker', 'run', '--detach', '--name', SERVER, '--network', NETWORK, '--network-alias', 'server',
    '--cpus', cpus, '--memory', '2g',
    '--mount', `type=bind,src=${ROOT}/server-config.json,dst=/prototype/server-config.json,readonly`,
    '--mount', `type=bind,src=${binary},dst=/tmp/prototype-binary`,
    '--mount', `type=bind,src=${ARTIFACTS},dst=/artifacts`];
  if (options.telemetry) {
    args.push('--env', 'OTLP_TRACE_ENDPOINT=http://collector:4318/v1/traces',
      '--env', 'OTLP_METRICS_ENDPOINT=http://collector:4318/v1/metrics',
      '--env', 'OTEL_BSP_SCHEDULE_DELAY=1000', '--env', 'OTEL_LOGS_EXPORTER=none');
  }
  if (options.profile && engine === 'node') {
    args.push('--entrypoint', engine, image, '--cpu-prof', '--cpu-prof-dir=/artifacts', ...entrypoint(image).slice(1));
  } else {
    if (options.profile) args.push('--env', 'BUN_OPTIONS=--cpu-prof --cpu-prof-dir=/artifacts');
    args.push(image);
  }
  const before = performance.now();
  run([...args, 'file:/prototype/server-config.json']);
  const executable = run(['docker', 'inspect', '--format', '{{.Path}}', SERVER]);
  if (basename(executable) !== engine) throw new Error(`Expected ${engine} as PID 1, found ${executable}`);
  for (let attempt = 0; attempt < 600; attempt++) {
    if (run(['docker', 'inspect', '--format', '{{.State.Running}}', SERVER]) !== 'true') {
      const logs = Bun.spawnSync(['docker', 'logs', '--tail', '40', SERVER]);
      throw new Error(`Server exited: ${logs.stdout}${logs.stderr}`);
    }
    const probe = Bun.spawnSync(['docker', 'exec', SERVER, engine, '-e',
      'fetch("http://localhost:8103/healthcheck").then(async r=>{if(!r.ok)process.exit(1);console.log(await r.text())}).catch(()=>process.exit(1))'],
      {timeout: 10_000});
    if (probe.success) {
      const health = JSON.parse(probe.stdout.toString());
      checkServerVersion(health.version);
      if (!['ok', 'postgres', 'redis'].every(key => health[key] === true)) {
        throw new Error(`Unhealthy dependencies: ${probe.stdout}`);
      }
      const result = {runtime: engine, startupSeconds: (performance.now() - before) / 1000, health};
      console.log(JSON.stringify(result));
      return result;
    }
    await Bun.sleep(1000);
  }
  throw new Error('Prototype readiness timed out');
}

export async function client(script: string, ...args: string[]) {
  const proc = Bun.spawn(['docker', 'run', '--rm', '--name', 'medbun-client', '--network', NETWORK,
    '--cpus', '1', '--memory', '512m', ...mounts, '--entrypoint', 'bun', IMAGE, `/prototype/${script}`, ...args],
    {stdout: 'pipe', stderr: 'pipe'});
  const [code, out, err] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  if (code !== 0) throw new Error(`${script} exited ${code}: ${err}${out}`);
  return out.trim();
}

function seedExists() {
  return sql("SELECT EXISTS(SELECT 1 FROM pg_database WHERE datname='prototype_seed')") === 't';
}

function hasFixture() {
  return existsSync(join(ARTIFACTS, 'fixture.json'));
}

async function seed() {
  if (seedExists()) {
    if (hasFixture()) return console.log('Synthetic seed snapshot already exists. Leaving it unchanged.');
    throw new Error('Missing fixture for seed snapshot');
  }
  if (hasFixture()) throw new Error('Partial fixture state. Inspect prototype artifacts before reseeding');
  console.log(await client('seed.ts'));
  const migration = () => sql('SELECT "version", "dataVersion", "firstBoot" FROM "DatabaseMigration" WHERE id = 1', 'medplum');
  console.log('Migration at end of seed', migration());
  const deadline = Date.now() + 300000;
  while (migration() !== '123|60|f') {
    if (Date.now() > deadline) throw new Error('Medplum 5.3.1 has pending migrations');
    await Bun.sleep(1000);
  }
  console.log('Migration at snapshot', migration());
  stop('seed');
  sql('CREATE EXTENSION IF NOT EXISTS pg_stat_statements', 'medplum');
  sql('VACUUM ANALYZE', 'medplum');
  sql('DROP DATABASE IF EXISTS prototype_seed');
  sql('CREATE DATABASE prototype_seed TEMPLATE medplum STRATEGY FILE_COPY');
}

export function restore() {
  if (!hasFixture() || !seedExists()) throw new Error('Restore requires the fixture and the prototype_seed database');
  stop();
  sql('DROP DATABASE medplum WITH (FORCE)');
  sql('CREATE DATABASE medplum TEMPLATE prototype_seed STRATEGY FILE_COPY');
  run(['docker', 'exec', REDIS, 'redis-cli', 'FLUSHALL']);
}

if (import.meta.main) {
  prepare();
  const [action, arg, cpus] = Bun.argv.slice(2);
  switch (action) {
    case 'start': {
      const engine = runtime(arg);
      stop();
      await start(engine, cpus);
      break;
    }
    case 'seed': await seed(); break;
    case 'restore': restore(); break;
    case 'native':
      for (const engine of RUNTIMES) {
        const result = run(['docker', 'run', '--rm', '--network', 'none',
          '--mount', `type=bind,src=${ROOT}/native-probe.ts,dst=/probe.ts,readonly`,
          '--entrypoint', engine, IMAGES[engine], '/probe.ts']);
        await Bun.write(join(ARTIFACTS, engine + '-native.json'), result);
        console.log(result);
      }
      break;
    case 'smoke': {
      const label = arg ? runtime(arg) : 'smoke';
      const result = await client('smoke.ts');
      await Bun.write(join(ARTIFACTS, label + '-smoke.log'), result);
      console.log(result);
      break;
    }
    case 'stop':
      stop();
      run(['docker', 'compose', 'stop']);
      break;
    default: throw new Error('Expected start, seed, restore, native, smoke, or stop');
  }
}
