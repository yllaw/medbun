import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Write } from './distributed-probe.ts';
import { ARTIFACTS, waitForHealth } from './prototype.ts';
import { checkLabels, IMAGE, run } from './release.ts';
import config from './server-config.json';

const rotations = [['blue', 'green'], ['green', 'blue']] as const;
type Replica = typeof rotations[number][number];

const image = JSON.parse(run(['docker', 'image', 'inspect', '--format', '{{json .}}', IMAGE]));
checkLabels(image.Config.Labels);
const project = 'medbun-distributed-' + crypto.randomUUID();
console.log(`Running Compose project ${project}`);
mkdirSync(ARTIFACTS, { recursive: true });
const scratch = mkdtempSync(join(ARTIFACTS, project + '-'));
const directory = join(scratch, 'scenario');
const writes: Write[] = [];

function compose(...args: string[]) {
  return run(['docker', 'compose', '-p', project, '-f', 'compose.yaml', '-f', 'compose.distributed.yaml', ...args],
    180_000, { ...Bun.env, MEDBUN_IMAGE: IMAGE, DISTRIBUTED_DIR: directory });
}

function container(replica: Replica) {
  const id = compose('ps', '-q', replica);
  assert.match(id, /^[0-9a-f]{64}$/);
  return id;
}

async function start(replica: Replica) {
  compose('up', '-d', '--no-deps', '--force-recreate', replica);
  const id = container(replica);
  assert.equal(run(['docker', 'inspect', '--format', '{{.Image}}', id]), image.Id);
  await waitForHealth(id, 'bun');
  return id;
}

async function write(replica: Replica) {
  const result = run(['docker', 'exec', container(replica), 'bun', '/probe/distributed-probe.ts', 'write'], 120_000);
  const saved: Write = JSON.parse(result);
  writes.push(saved);
  await Bun.write(join(directory, 'writes.json'), JSON.stringify(writes));
  console.log(`${replica} stored Binary/${saved.file.id} and completed Task/${saved.taskId}`);
}

function verify(replica: Replica) {
  const result = run(['docker', 'exec', container(replica), 'bun', '/probe/distributed-probe.ts', 'read'], 120_000);
  assert.equal(JSON.parse(result).verified, writes.length);
  console.log(`${replica} verified ${writes.length} via FHIR, signed URLs, S3 and queued Tasks`);
}

try {
  mkdirSync(directory);
  const signingKeyPassphrase = crypto.randomUUID();
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const signingKey = privateKey.export({
    type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: signingKeyPassphrase,
  });
  await Bun.write(join(directory, 'server.json'), JSON.stringify({
    ...config, binaryStorage: 's3:medbun', awsRegion: 'us-east-1', signingKey, signingKeyPassphrase,
  }));

  compose('up', '-d', '--wait', 'postgres', 'redis', 'storage');
  await start('blue');
  await start('green');
  await write('blue');
  verify('green');

  for (const [outgoing, survivor] of rotations) {
    const old = container(outgoing);
    const peer = container(survivor);
    compose('stop', outgoing);
    const exit = JSON.parse(run(['docker', 'inspect', '--format', '{{json .State}}', old]));
    assert.equal(exit.Status, 'exited');
    assert.equal(exit.ExitCode, 0);
    assert.equal(exit.OOMKilled, false);
    console.log(`${outgoing} stopped, serving through ${survivor}`);
    verify(survivor);
    await write(survivor);
    assert.notEqual(await start(outgoing), old);
    assert.equal(container(survivor), peer);
    verify(outgoing);
  }
  verify('blue');
} finally {
  try {
    compose('down', '--volumes', '--timeout', '60');
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
console.log('Distributed deployment passed both rolling replacements.');
