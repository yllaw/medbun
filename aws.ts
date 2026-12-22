import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { assertObject, syntheticSecret } from './api.ts';
import type { StoredBinary } from './aws-probe.ts';
import { ARTIFACTS, waitForHealth } from './prototype.ts';
import { checkLabels, IMAGE, NODE_IMAGE, ROOT, run } from './release.ts';
import { pendingRetry, verifyDrained } from './replacement-queue.ts';

const runtimes = { blue: 'bun', green: 'node' } as const;
type Replica = keyof typeof runtimes;

export function verifyMissingSecret(exit: number | null, logs: string) {
  assert.equal(exit, 1, 'Expected startup to fail');
  assert.ok(logs.includes('Fatal error during startup') && logs.includes('ResourceNotFoundException') &&
    logs.includes('Required Redis secret is missing'), 'Missing expected startup diagnostic');
  assert.ok(!logs.includes(syntheticSecret) && !logs.includes('PRIVATE KEY') && !logs.includes('signingKeyPassphrase'),
    'Startup diagnostic exposed a fixture secret');
}

export function verifyConfigReads(audit: unknown) {
  assertObject(audit);
  for (const replica of Object.keys(runtimes)) {
    assert.deepEqual(audit[`/medbun/missing-${replica}/`], { first: 1, next: 1, database: 1, redis: 0, missing: 1 });
    assert.deepEqual(audit[`/medbun/${replica}/`], { first: 2, next: 2, database: 2, redis: 2, missing: 0 });
  }
}

async function main() {
  const project = 'medbun-aws-' + crypto.randomUUID();
  const directory = join(ARTIFACTS, project);
  const env = { ...Bun.env, MEDBUN_IMAGE: IMAGE, NODE_IMAGE, DISTRIBUTED_DIR: directory };
  const stack = ['docker', 'compose', '-p', project, '-f', 'compose.yaml', '-f', 'compose.distributed.yaml', '-f', 'compose.aws.yaml'];
  const compose = (...args: string[]) => run([...stack, ...args], 180_000, env);
  const redis = (...args: string[]) => compose('exec', '-T', 'redis', 'redis-cli', '-e', '--raw', ...args);
  const blue = JSON.parse(run(['docker', 'image', 'inspect', '--format', '{{json .}}', IMAGE]));
  checkLabels(blue.Config.Labels);
  const images = { blue: blue.Id, green: run(['docker', 'image', 'inspect', '--format', '{{.Id}}', NODE_IMAGE]) };
  const writes: StoredBinary[] = [];

  function missingSecret(replica: Replica) {
    const name = `${project}-missing-${replica}`;
    const result = Bun.spawnSync([...stack, 'run', '--rm', '--name', name, '--no-deps', '-T', replica, `aws:/medbun/missing-${replica}/,env`],
      { cwd: ROOT, env, timeout: 90_000 });
    if (result.signalCode) Bun.spawnSync(['docker', 'rm', '-f', name], { timeout: 30_000 });
    verifyMissingSecret(result.exitCode, result.stdout.toString() + result.stderr.toString());
    console.log(`${runtimes[replica]} rejected the missing Redis secret without logging secret values`);
  }

  function container(replica: Replica) {
    const id = compose('ps', '-q', replica);
    assert.match(id, /^[0-9a-f]{64}$/);
    return id;
  }

  async function start(replica: Replica) {
    compose('up', '-d', '--no-deps', '--force-recreate', replica);
    const id = container(replica);
    assert.equal(run(['docker', 'inspect', '-f', '{{.Image}}', id]), images[replica]);
    await waitForHealth(id, runtimes[replica]).catch(() => {
      throw new Error(`${replica} failed readiness with AWS configuration and MEDPLUM_PORT=8103`);
    });
    return id;
  }

  function probe<T = unknown>(replica: Replica, action: 'sign' | 'put' | 'read' | 'start' | 'complete', input?: unknown): T {
    const script = action === 'start' || action === 'complete' ? 'replacement-probe.ts' : 'aws-probe.ts';
    const id = container(replica);
    const result = Bun.spawnSync(['docker', 'run', '--rm', '-i', '--network', 'container:' + id, '--volumes-from', id + ':ro',
      '--mount', `type=bind,src=${ROOT}/${script},dst=/probe/${script},readonly`,
      '--mount', `type=bind,src=${directory},dst=/artifacts,readonly`,
      '-e', 'AWS_ENDPOINT_URL_S3=http://storage:8333', '-e', 'AWS_ACCESS_KEY_ID=synthetic', '-e', 'AWS_SECRET_ACCESS_KEY=' + syntheticSecret,
      '--entrypoint', 'bun', images.blue, '/probe/' + script, action],
    { timeout: 120_000, stdin: Buffer.from(JSON.stringify(input ?? null)) });
    assert.ok(result.success, `${replica} failed ${script} ${action} (exit ${result.exitCode})`);
    try {
      return JSON.parse(result.stdout.toString());
    } catch {
      throw new Error(`${replica} returned invalid JSON for ${script} ${action}`);
    }
  }

  function verify(replica: Replica) {
    assert.deepEqual(probe(replica, 'read', writes), { verified: writes.length });
  }

  mkdirSync(directory, { recursive: true });
  try {
    console.log(`Running Compose project ${project}`);
    compose('up', '-d', '--wait', 'postgres', 'redis', 'storage', 'aws');
    missingSecret('blue');
    missingSecret('green');
    await start('blue');
    await start('green');

    for (const [outgoing, survivor] of [['blue', 'green'], ['green', 'blue']] as const) {
      const old = container(outgoing);
      const peer = container(survivor);
      const urls = probe(outgoing, 'sign');
      writes.push(probe<StoredBinary>(survivor, 'put', urls));
      verify(outgoing);
      const pending = probe(outgoing, 'start');
      assertObject(pending);
      const { patientId, taskId } = pending;
      assert.ok(typeof patientId === 'string' && typeof taskId === 'string');
      await Bun.write(join(directory, 'pending.json'), JSON.stringify(pending));
      compose('stop', outgoing);
      const exit = JSON.parse(run(['docker', 'inspect', '-f', '{{json .State}}', old]));
      assert.equal(exit.Status, 'exited');
      assert.equal(exit.ExitCode, 0);
      assert.equal(exit.OOMKilled, false);
      const delayed = pendingRetry(redis, patientId);
      verify(survivor);
      assert.deepEqual(probe(survivor, 'complete'), { taskId, status: 'completed' });
      verifyDrained(redis, delayed.jobId, patientId);
      assert.notEqual(await start(outgoing), old);
      assert.equal(container(survivor), peer);
      verify(outgoing);
      console.log(`Replaced ${runtimes[outgoing]}. ${runtimes[survivor]} completed the retry. Verified Binary downloads: ${writes.length}`);
    }
    const counts = compose('exec', '-T', 'aws', 'bun', '-e',
      'fetch("http://localhost:8080/audit").then(r => r.text()).then(console.log)');
    verifyConfigReads(JSON.parse(counts));
  } finally {
    try {
      compose('down', '--volumes', '--timeout', '60');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
  console.log('AWS configuration and mixed replica checks passed.');
}

if (import.meta.main) await main();
