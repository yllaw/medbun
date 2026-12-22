import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { ARTIFACTS } from './prototype.ts';
import { checkLabels, IMAGE, NODE_IMAGE, PINNED, run } from './release.ts';
import { type Comparison, platformDigest, recoveryTable, trials } from './resilience-report.ts';

function inspect(reference: string) {
  const image = JSON.parse(run(['docker', 'image', 'inspect', '--format', '{{json .}}', reference]));
  assert.equal(image.Os, 'linux');
  assert.ok(image.Architecture === 'amd64' || image.Architecture === 'arm64');
  return image;
}

function manifest(reference: string, arch: string) {
  const index = run(['docker', 'buildx', 'imagetools', 'inspect', reference, '--format', '{{json .Manifest}}'], 60_000);
  return platformDigest(JSON.parse(index), reference, arch);
}

const pinned = Bun.env.MEDBUN_RECOVERY_IMAGE;
if (pinned !== undefined) assert.match(pinned, /^ghcr\.io\/yllaw\/medbun@sha256:[a-f0-9]{64}$/);
const reference = pinned ?? IMAGE;
const bun = inspect(reference);
const node = inspect(NODE_IMAGE);
checkLabels(bun.Config.Labels);
const architecture = bun.Architecture;
assert.equal(node.Architecture, architecture);
const comparison: Comparison = {
  architecture, pins: PINNED,
  images: {
    bun: { id: bun.Id, reference, manifest: reference === IMAGE ? undefined : manifest(reference, architecture) },
    node: { id: node.Id, manifest: manifest(NODE_IMAGE, architecture) },
  },
  trials: [],
};

for (const [runtime, mode] of trials) {
  console.log('PostgreSQL interruption on', architecture, runtime, mode);
  const id = crypto.randomUUID();
  const child = Bun.spawnSync([process.execPath, 'resilience.ts', '--postgres-only', '--runtime', runtime,
    ...(mode === 'supervised' ? ['--supervised'] : [])], {
    env: { ...Bun.env, MEDBUN_RECOVERY_ID: id }, stdout: 'inherit', stderr: 'inherit',
  });
  const evidence = async (name: string) => {
    const file = Bun.file(join(ARTIFACTS, 'medbun-resilience-' + id, 'evidence', name + '.json'));
    if (await file.exists()) return file.json();
  };
  comparison.trials.push({ runtime, mode, exitCode: child.exitCode,
    process: await evidence('process'), traffic: await evidence('postgres') });
}
const table = recoveryTable(comparison, architecture, PINNED);
await Bun.write(join(ARTIFACTS, 'recovery.json'), JSON.stringify(comparison, null, 2));
console.log(table);
if (Bun.env.GITHUB_STEP_SUMMARY) appendFileSync(Bun.env.GITHUB_STEP_SUMMARY, table + '\n');
if (comparison.trials.some(t => t.exitCode !== 0)) process.exitCode = 1;
