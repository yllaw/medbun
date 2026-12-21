import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compatibility, registry, repository } from './published.ts';
import { imageTag, PINNED, pins, run } from './release.ts';

const digest = /^sha256:[0-9a-f]{64}$/;
type ImageIndex = {
  digest: string;
  manifests: { digest: string; platform: { os: string; architecture: string } }[];
};
type Artifact = {
  expired: boolean;
  workflow_run: { id: number; head_branch: string; head_sha: string; repository_id: number; head_repository_id: number };
};
type Origin = { id: number; head_sha: string; head_branch: string; path: string; event: string };
type Notes = {
  tag_name: string; target_commitish: string; body: string; draft: boolean; prerelease: boolean;
  assets: { name: string; digest: string }[];
};

export function selectRun(artifacts: Artifact[], lookup: (id: number) => Origin) {
  for (const { expired, workflow_run: source } of artifacts) {
    if (expired || source.head_branch !== 'main' || source.head_repository_id !== source.repository_id) continue;
    const origin = lookup(source.id);
    if (origin.id === source.id && origin.head_sha === source.head_sha && /^[0-9a-f]{40}$/.test(origin.head_sha) &&
        origin.head_branch === 'main' && origin.path === '.github/workflows/release.yml' &&
        ['workflow_dispatch', 'schedule'].includes(origin.event)) return origin;
  }
  throw new Error('No retained publication evidence from Release on main. Inspect the original run before proceeding.');
}

export function releaseBody(tag: string, index: ImageIndex, tested: Record<string, string>, file: string, origin: Origin) {
  assert.match(index.digest, digest);
  assert.equal(index.manifests.length, 2);
  for (const arch of ['amd64', 'arm64']) {
    const entry = index.manifests.find(m => m.platform.os === 'linux' && m.platform.architecture === arch);
    assert.ok(entry, 'Missing linux/' + arch);
    assert.match(entry.digest, digest);
    assert.equal(entry.digest, tested[arch], 'Published image differs from the tested ' + arch + ' image');
  }
  assert.notEqual(tested.amd64, tested.arm64);
  const testedPins = pins(file);
  const version = testedPins.MEDPLUM_IMAGE.split('@')[0].split(':')[1];
  assert.equal(imageTag(version), tag, 'Wrong Medplum version in publication evidence');
  assert.equal(testedPins.BUN_IMAGE, PINNED.BUN_IMAGE);
  assert.equal(testedPins.MEDBUN_REVISION, PINNED.MEDBUN_REVISION);
  const repo = 'https://github.com/' + repository;
  const source = repo + '/blob/' + origin.head_sha;
  return [
    'Pin `' + registry + '@' + index.digest + '` for Linux AMD64 and ARM64.', '',
    '[Compatibility and rollback checks](' + repo + '/actions/runs/' + origin.id + ') · ' +
    '[Changelog](' + source + '/CHANGELOG.md) · [Staging guide](' + source + '/docs/migration.md)', '',
    '```json', JSON.stringify(compatibility(testedPins, registry + '@' + index.digest, tested, origin.id), null, 2), '```', '',
    '```', ...file.split('\n').filter(line => /^ARG [A-Z0-9_]+=/.test(line)), '```',
  ].join('\n');
}

function nextStep(tag: string, notes: Notes | undefined, body: string, sha: string, file: string) {
  if (!notes) return 'create';
  assert.ok(notes.tag_name === tag && notes.target_commitish === sha && !notes.prerelease &&
    [body, body.replace(/```json\n[^]+?\n```\n\n/, '')].includes(notes.body.replaceAll('\r\n', '\n').trim()),
    'Refusing to change conflicting release metadata');
  assert.ok(notes.assets.every(asset => asset.name === 'Dockerfile'), 'Unexpected release assets');
  const asset = notes.assets.find(item => item.name === 'Dockerfile');
  if (!asset) {
    assert.ok(notes.draft, 'Published release is missing its Dockerfile');
    return 'upload';
  }
  assert.equal(asset.digest, 'sha256:' + Bun.CryptoHasher.hash('sha256', file, 'hex'));
  return notes.draft ? 'publish' : 'done';
}

export function reconcile(tag: string, command = run, delay = Bun.sleepSync) {
  assert.ok(tag && /^\d+\.\d+\.\d+-bun\d+\.\d+\.\d+-r[1-9]\d*$/.test(tag), 'Invalid release tag');
  const artifact = 'publication-' + tag;
  const api = (path: string) => JSON.parse(command(['gh', 'api', 'repos/' + repository + '/' + path], 30_000));
  const origin = selectRun(api('actions/artifacts?per_page=100&name=' + artifact).artifacts,
    id => api('actions/runs/' + id));
  const ref = 'refs/tags/' + tag;
  const existing = command(['git', 'ls-remote', '--tags', 'https://github.com/' + repository + '.git', ref, ref + '^{}'], 45_000);
  if (existing) {
    const refs = new Map(existing.split('\n').map(line => {
      const [sha, name] = line.split('\t');
      return [name, sha] as const;
    }));
    assert.equal(refs.get(ref + '^{}') ?? refs.get(ref), origin.head_sha, 'Existing Git tag points at another commit');
  }
  const directory = mkdtempSync(join(tmpdir(), 'publication-'));
  try {
    command(['gh', 'run', 'download', String(origin.id), '--repo', repository, '-n', artifact, '-D', directory], 60_000);
    const path = join(directory, 'Dockerfile');
    const file = readFileSync(path, 'utf8');
    const tested = JSON.parse(readFileSync(join(directory, 'images.json'), 'utf8'));
    const index = JSON.parse(command(['docker', 'buildx', 'imagetools', 'inspect', registry + ':' + tag,
      '--format', '{{json .Manifest}}'], 60_000));
    const body = releaseBody(tag, index, tested, file, origin);
    const release = (action: string, ...rest: string[]) =>
      command(['gh', 'release', action, tag, '--repo', repository, ...rest], 60_000);
    const order = { create: 1, upload: 2, publish: 3, done: 4 };
    let lastWrite: keyof typeof order | undefined;
    let retries = 0;
    for (;;) {
      const all: Notes[] = JSON.parse(command(['gh', 'api', '--paginate', '--slurp',
        'repos/' + repository + '/releases?per_page=100'], 60_000)).flat();
      const matches: Notes[] = all.filter(n => n.tag_name === tag);
      assert.ok(matches.length <= 1, 'Multiple releases for ' + tag);
      const step = nextStep(tag, matches[0], body, origin.head_sha, file);
      if (lastWrite && order[step] <= order[lastWrite]) {
        assert.ok(retries < 5, 'Release did not converge after ' + lastWrite + ' for ' + tag);
        delay(500 * 2 ** retries++);
        continue;
      }
      console.log(tag, step);
      if (step === 'done') break;
      if (step === 'create') release('create', '--target', origin.head_sha, '--title', 'Medbun ' + tag, '--notes', body, '--draft');
      if (step === 'upload') release('upload', path);
      if (step === 'publish') release('edit', '--draft=false', '--latest=false');
      lastWrite = step;
      retries = 0;
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

if (import.meta.main) reconcile(Bun.env.TAG ?? '');
