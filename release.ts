import { chmodSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const ROOT = import.meta.dir;
const dockerfile = join(ROOT, 'Dockerfile');
const server = 'medplum/medplum-server';
const versionPattern = String.raw`[0-9]+\.[0-9]+\.[0-9]+`;
const digestPattern = 'sha256:[0-9a-f]{64}';
const commitPattern = '[0-9a-f]{40}';

export function pins(text: string) {
  const header = text.split('\nFROM ', 1)[0];
  function pin(name: string, pattern: string) {
    const values = [...header.matchAll(new RegExp(`^ARG ${name}=(.*)$`, 'gm'))];
    if (values.length !== 1 || !new RegExp(`^${pattern}$`).test(values[0][1])) {
      throw new Error(`Expected one valid global ARG ${name} in Dockerfile`);
    }
    return values[0][1];
  }
  return {
    MEDBUN_REVISION: pin('MEDBUN_REVISION', '[1-9][0-9]{0,8}'),
    BUN_IMAGE: pin('BUN_IMAGE', `oven/bun:${versionPattern}@${digestPattern}`),
    MEDPLUM_IMAGE: pin('MEDPLUM_IMAGE', `${server}:${versionPattern}@${digestPattern}`),
    MEDPLUM_COMMIT: pin('MEDPLUM_COMMIT', commitPattern),
    MEDPLUM_SHA256: pin('MEDPLUM_SHA256', '[0-9a-f]{64}'),
  };
}

declare const MEDBUN_BUILD_PINS: string;
export const PINNED = pins(typeof MEDBUN_BUILD_PINS === 'string' ? MEDBUN_BUILD_PINS : readFileSync(dockerfile, 'utf8'));
export const NODE_IMAGE = PINNED.MEDPLUM_IMAGE;
export const MEDPLUM_VERSION = NODE_IMAGE.split('@')[0].split(':')[1];
export const BUN_VERSION = PINNED.BUN_IMAGE.split('@')[0].split(':')[1];
export const MEDBUN_REVISION = PINNED.MEDBUN_REVISION;
export function imageTag(version: string, revision = MEDBUN_REVISION) {
  return `${version}-bun${BUN_VERSION}-r${revision}`;
}
export const IMAGE = `medbun:${imageTag(MEDPLUM_VERSION)}`;

export function run(cmd: string[], timeout?: number, env = Bun.env) {
  const result = Bun.spawnSync(cmd, {cwd: ROOT, timeout, env, stdout: 'pipe', stderr: 'pipe'});
  if (!result.success) throw new Error(`${cmd.slice(0, 3).join(' ')} failed: ${result.stderr}${result.stdout}`);
  return result.stdout.toString().trim();
}

export async function releaseRefs(
  lookup = () => run(['git', 'ls-remote', '--tags', 'https://github.com/medplum/medplum.git', 'v*'], 45_000),
  delay = Bun.sleep,
) {
  for (let attempt = 0; ; attempt++) {
    try {
      return lookup();
    } catch (err) {
      if (attempt === 2) throw err;
      await delay(1000 * 2 ** attempt);
    }
  }
}

export function selectTag(refs: string, requested?: string) {
  const tags = new Map<string, string>();
  const commits = new Map<string, string>();
  const pattern = new RegExp(`^(\\S+)\\s+refs/tags/v(${versionPattern})(\\^\\{\\})?$`);
  for (const line of refs.split(/\r?\n/)) {
    const match = line.match(pattern);
    if (!match) continue;
    const [, sha, version, peeled] = match;
    if (!new RegExp(`^${commitPattern}$`).test(sha)) throw new Error(`Invalid Git object for v${version}`);
    (peeled ? commits : tags).set(version, sha);
  }
  const version = requested ?? [...tags.keys()].sort(Bun.semver.order).at(-1);
  if (!version || !tags.has(version)) throw new Error(`Missing stable Medplum tag ${version ?? ''}`);
  return {version, commit: commits.get(version) ?? tags.get(version)!};
}

async function download(commit: string) {
  const response = await fetch(`https://codeload.github.com/medplum/medplum/tar.gz/${commit}`,
    {signal: AbortSignal.timeout(120_000)});
  if (!response.ok) throw new Error(`Source download failed (${response.status})`);
  return response;
}

export async function sourceHash(commit: string, version: string, response: Response) {
  const folder = mkdtempSync(join(tmpdir(), 'medbun-source-'));
  try {
    const archive = join(folder, 'source.tar.gz');
    await Bun.write(archive, response);
    const digest = new Bun.CryptoHasher('sha256');
    for await (const bytes of Bun.file(archive).stream()) digest.update(bytes);
    const pkg = JSON.parse(run(['tar', '-xOzf', archive, `medplum-${commit}/packages/server/package.json`]));
    if (pkg.name !== '@medplum/server' || pkg.version !== version) {
      throw new Error(`Server package does not match v${version}`);
    }
    return digest.digest('hex');
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
}

function imageDigest(image: string): string {
  return run(['docker', 'buildx', 'imagetools', 'inspect', image, '--format', '{{.Manifest.Digest}}']);
}

export async function sync(requested?: string, file = dockerfile,
  resolve = {releaseRefs, imageDigest, download}) {
  const original = readFileSync(file, 'utf8');
  const current = pins(original);
  const {version, commit} = selectTag(await resolve.releaseRefs(), requested);
  const image = `${server}:${version}`;
  const digest = resolve.imageDigest(image);
  if (!new RegExp(`^${digestPattern}$`).test(digest)) throw new Error(`Invalid digest for ${image}`);
  const updates = {
    MEDPLUM_IMAGE: `${image}@${digest}`,
    MEDPLUM_COMMIT: commit,
    MEDPLUM_SHA256: await sourceHash(commit, version, await resolve.download(commit)),
  };
  let updated = original;
  for (const [name, value] of Object.entries(updates)) {
    updated = updated.replace(new RegExp(`^ARG ${name}=.*$`, 'm'), `ARG ${name}=${value}`);
  }
  if (!Bun.deepEquals(pins(updated), {...current, ...updates})) throw new Error('Could not update all Medplum pins');
  if (updated !== original) {
    const dir = mkdtempSync(file + '.tmp-');
    try {
      const candidate = join(dir, 'Dockerfile');
      await Bun.write(candidate, updated);
      chmodSync(candidate, statSync(file).mode);
      if (readFileSync(file, 'utf8') !== original) throw new Error('Dockerfile changed during sync');
      renameSync(candidate, file);
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  }
  return `Medplum ${version} at ${commit}`;
}

export function checkServerVersion(version: string, release = MEDPLUM_VERSION, commit = PINNED.MEDPLUM_COMMIT) {
  const revision = version.slice(release.length + 1);
  if (!version.startsWith(release + '-') || revision.length < 7 || !commit.startsWith(revision)) {
    throw new Error(`Expected Medplum ${release} at ${commit}, found ${version}`);
  }
}

export function checkLabels(labels: Record<string, string>, revision = MEDBUN_REVISION) {
  if (labels['org.opencontainers.image.base.name'] !== NODE_IMAGE ||
      labels['org.opencontainers.image.revision'] !== PINNED.MEDPLUM_COMMIT ||
      labels['io.medbun.bun'] !== PINNED.BUN_IMAGE ||
      labels['io.medbun.revision'] !== revision) throw new Error('Image does not match release pins');
}

function build() {
  const result = Bun.spawnSync(['docker', 'build', '-t', IMAGE, '.'], {cwd: ROOT, stdout: 'inherit', stderr: 'inherit'});
  if (!result.success) throw new Error('Docker build failed');
  checkLabels(JSON.parse(run(['docker', 'image', 'inspect', '-f', '{{json .Config.Labels}}', IMAGE])));
  const output = run(['docker', 'run', '--rm', '--network', 'none', '--entrypoint', 'bun', IMAGE, '-e',
    'import { MEDPLUM_VERSION } from "@medplum/core"; console.log(Bun.version, MEDPLUM_VERSION, Bun.which("node"))']);
  const [actual, version, node] = output.split(/\s+/);
  if (actual !== BUN_VERSION || node !== 'null') throw new Error(`Unexpected runtimes in ${IMAGE}: ${output}`);
  checkServerVersion(version);
  console.log(`${IMAGE} runs Medplum ${version} on Bun ${actual}`);
}

if (import.meta.main) {
  const [command, flag, value, ...rest] = Bun.argv.slice(2);
  if (command === 'sync' && (!flag || (flag === '--version' && value && !rest.length))) console.log(await sync(value));
  else if (command === 'build' && !flag) build();
  else if (command === 'image' && !flag) console.log(IMAGE);
  else if (command === 'version' && !flag) console.log(MEDPLUM_VERSION);
  else if (command === 'verify-labels' && flag && !value) checkLabels(await Bun.file(flag).json());
  else throw new Error('Use sync [--version X.Y.Z], build, image, version, or verify-labels FILE');
}
