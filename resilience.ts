import assert from 'node:assert/strict';
import { chmodSync, cpSync, mkdirSync, readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { ARTIFACTS, waitForHealth } from './prototype.ts';
import { checkLabels, IMAGE, run } from './release.ts';
import { checkRestarts, verifySupervision, watchServer } from './resilience-supervision.ts';

const args = Bun.argv.slice(2);
const supervised = args.length === 1 && args[0] === '--supervised';
assert.ok(!args.length || supervised, 'Usage: bun resilience.ts [--supervised]');
const image = JSON.parse(run(['docker', 'image', 'inspect', '--format', '{{json .}}', IMAGE]));
checkLabels(image.Config.Labels);
const project = 'medbun-resilience-' + crypto.randomUUID();
const directory = join(ARTIFACTS, project);
const storage = join(directory, 'binary');
const evidence = join(directory, 'evidence');
for (const path of [storage, evidence]) {
  mkdirSync(path, { recursive: true });
  chmodSync(path, 0o777);
}
const env = { ...Bun.env, ROLLBACK_STORAGE: storage, RESILIENCE_EVIDENCE: evidence,
  ROLLBACK_NODE_IMAGE: IMAGE, MEDBUN_IMAGE: IMAGE };

function compose(...args: string[]) {
  return run(['docker', 'compose', '-p', project, '-f', 'compose.yaml', '-f', 'compose.rollback.yaml',
    '-f', 'examples/compose.medbun.yaml', '-f', 'compose.resilience.yaml',
    ...(supervised ? ['-f', 'examples/compose.supervised.yaml'] : []), ...args], 180_000, env);
}

function stopCleanly(service: string, id: string) {
  compose('stop', '-t', '60', service);
  assert.equal(run(['docker', 'inspect', '-f', '{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}}', id]),
    'exited 0 false', service + ' failed to stop cleanly');
}

async function untilSignal(name: string) {
  const deadline = performance.now() + 120_000;
  while (performance.now() < deadline) {
    if (await Bun.file(join(evidence, name)).exists()) return;
    if (!compose('ps', '-q', '--status', 'running', 'traffic')) break;
    await Bun.sleep(250);
  }
  throw new Error('Traffic client failed to reach ' + name);
}

try {
  compose('up', '-d', '--wait', 'postgres', 'redis');
  compose('up', '-d', '--no-deps', 'medplum-server');
  const server = compose('ps', '-q', 'medplum-server');
  assert.equal(run(['docker', 'inspect', '-f', '{{.Image}}', server]), image.Id);
  await waitForHealth(server, 'bun');
  compose('up', '-d', 'traffic');
  let restarts = 0;
  for (const service of ['medplum-server', 'postgres', 'redis']) {
    await untilSignal(service + '-ready');
    console.log('Stopping ' + service + ' under traffic');
    const id = compose('ps', '-q', service);
    if (supervised) checkRestarts(server, restarts);
    const outage = supervised && service === 'postgres' ? watchServer(server, project, evidence) : undefined;
    stopCleanly(service, id);
    await Bun.write(join(evidence, service + '-down'), '');
    await untilSignal(service + '-observed');
    outage?.interruptIfRunning();
    let report;
    try {
      compose('start', service);
      await Bun.write(join(evidence, service + '-started'), '');
      await untilSignal(service + '-recovered');
      await waitForHealth(server, 'bun');
    } finally {
      report = outage?.record();
    }
    if (report) {
      verifySupervision(report);
      restarts = report.restarts;
    }
  }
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
  await waitForHealth(server, 'bun');
  await Bun.write(join(evidence, 'restored'), '');
  const client = compose('ps', '-aq', 'traffic');
  assert.equal(run(['docker', 'wait', client], 120_000), '0', 'Traffic validation failed');
  stopCleanly('medplum-server', server);
  if (supervised) checkRestarts(server, 0);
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
