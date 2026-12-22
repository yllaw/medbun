import assert from 'node:assert/strict';
import { chmodSync, cpSync, mkdirSync, readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { ARTIFACTS, runtime, waitForHealth } from './prototype.ts';
import { checkLabels, IMAGE, NODE_IMAGE, run } from './release.ts';
import { checkRestarts, watchServer } from './resilience-supervision.ts';

const { values } = parseArgs({ options: {
  runtime: { type: 'string' }, supervised: { type: 'boolean' }, 'postgres-only': { type: 'boolean' },
} });
const engine = runtime(values.runtime ?? 'bun');
const { supervised, 'postgres-only': postgresOnly } = values;
const pinned = Bun.env.MEDBUN_RECOVERY_IMAGE;
if (pinned !== undefined) assert.match(pinned, /^ghcr\.io\/yllaw\/medbun@sha256:[0-9a-f]{64}$/);
const medbun = pinned ?? IMAGE;
const inspect = (ref: string) => JSON.parse(run(['docker', 'image', 'inspect', '--format', '{{json .}}', ref]));
const traffic = inspect(medbun);
checkLabels(traffic.Config.Labels);
const image = engine === 'bun' ? traffic : inspect(NODE_IMAGE);
assert.ok(image.Os === 'linux' && ['amd64', 'arm64'].includes(image.Architecture));
assert.equal(image.Architecture, traffic.Architecture);
const project = 'medbun-resilience-' + crypto.randomUUID();
const id = Bun.env.MEDBUN_RECOVERY_ID;
if (id !== undefined) assert.match(id, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
const directory = join(ARTIFACTS, id ? 'medbun-resilience-' + id : project);
mkdirSync(ARTIFACTS, { recursive: true });
mkdirSync(directory);
const storage = join(directory, 'binary');
const evidence = join(directory, 'evidence');
for (const path of [storage, evidence]) {
  mkdirSync(path);
  chmodSync(path, 0o777);
}
const env = { ...Bun.env, ROLLBACK_STORAGE: storage, RESILIENCE_EVIDENCE: evidence,
  ROLLBACK_NODE_IMAGE: NODE_IMAGE, MEDBUN_IMAGE: medbun, MEDBUN_POSTGRES_ONLY: postgresOnly ? '1' : '0' };

function compose(...args: string[]) {
  return run(['docker', 'compose', '-p', project, '-f', 'compose.yaml', '-f', 'compose.rollback.yaml',
    ...(engine === 'bun' ? ['-f', 'examples/compose.medbun.yaml'] : []), '-f', 'compose.resilience.yaml',
    ...(supervised ? ['-f', 'examples/compose.supervised.yaml'] : []), ...args], 180_000, env);
}

function stopCleanly(service: string, id: string) {
  compose('stop', '-t', '60', service);
  assert.equal(run(['docker', 'inspect', '-f', '{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}}', id]),
    'exited 0 false', service + ' failed to stop cleanly');
}

async function untilSignal(name: string) {
  const deadline = performance.now() + 120_000;
  const signal = Bun.file(join(evidence, name));
  while (performance.now() < deadline) {
    if (await signal.exists()) return;
    if (!compose('ps', '-q', '--status', 'running', 'traffic')) break;
    await Bun.sleep(250);
  }
  if (await signal.exists()) return;
  throw new Error('Traffic client failed to reach ' + name);
}

async function restore(server: string, restarts: number) {
  console.log('Restoring a quiescent backup into a fresh database and binary directory');
  stopCleanly('medplum-server', server);
  if (supervised) checkRestarts(server, restarts);
  const pg = (...args: string[]) => compose('exec', '-T', 'postgres', ...args);
  pg('pg_dump', '-U', 'prototype', '-Fc', '-f', '/tmp/backup.dump', 'medplum');
  pg('createdb', '-U', 'prototype', '-T', 'template0', 'restored');
  pg('pg_restore', '-U', 'prototype', '--exit-on-error', '-d', 'restored', '/tmp/backup.dump');
  pg('psql', '-U', 'prototype', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1',
    '-c', 'ALTER DATABASE medplum RENAME TO original', '-c', 'ALTER DATABASE restored RENAME TO medplum');
  const backup = join(directory, 'backup');
  renameSync(storage, backup);
  cpSync(backup, storage, { recursive: true });
  chmodSync(storage, 0o777);
  for (const item of readdirSync(storage, { recursive: true, withFileTypes: true })) {
    if (item.isDirectory()) chmodSync(join(item.parentPath, item.name), 0o777);
  }
  compose('up', '-d', '--force-recreate', '--renew-anon-volumes', 'redis');
  compose('start', 'medplum-server');
  await waitForHealth(server, engine);
  await Bun.write(join(evidence, 'restored'), '');
}

function waitForTraffic() {
  const client = compose('ps', '-aq', 'traffic');
  assert.equal(run(['docker', 'wait', client], 120_000), '0', 'Traffic validation failed');
}

try {
  compose('up', '-d', '--wait', 'postgres', 'redis');
  compose('up', '-d', '--no-deps', 'medplum-server');
  const server = compose('ps', '-q', 'medplum-server');
  assert.equal(run(['docker', 'inspect', '-f', '{{.Image}}', server]), image.Id);
  await waitForHealth(server, engine);
  compose('up', '-d', 'traffic');
  let restarts = 0;
  for (const service of postgresOnly ? ['postgres'] : ['medplum-server', 'postgres', 'redis']) {
    await untilSignal(service + '-ready');
    console.log('Stopping ' + service + ' under traffic');
    const id = compose('ps', '-q', service);
    checkRestarts(server, restarts);
    const outage = service === 'postgres' ? watchServer(server, project, evidence, {
      runtime: engine, mode: supervised ? 'supervised' : 'strict', imageId: image.Id, architecture: image.Architecture,
    }) : undefined;
    let recovered = false;
    try {
      stopCleanly(service, id);
      await Bun.write(join(evidence, service + '-down'), '');
      await untilSignal(service + '-observed');
      outage?.interruptIfRunning();
      compose('start', service);
      await Bun.write(join(evidence, service + '-started'), '');
      await untilSignal(service + '-recovered');
      await waitForHealth(server, engine);
      if (postgresOnly) waitForTraffic();
      recovered = true;
    } finally {
      if (outage) restarts = outage.record(recovered).restarts;
    }
  }
  if (!postgresOnly) {
    await restore(server, restarts);
    waitForTraffic();
    restarts = 0;
  }
  stopCleanly('medplum-server', server);
  checkRestarts(server, restarts);
  console.log('Recovery verified. Evidence in ' + evidence);
} catch (error) {
  console.log(compose('logs', '--tail', '45', 'medplum-server'));
  throw error;
} finally {
  try {
    console.log(compose('logs', '--no-log-prefix', 'traffic'));
  } finally {
    compose('down', '--volumes', '--timeout', '60');
  }
}
