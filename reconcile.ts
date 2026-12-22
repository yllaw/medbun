import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyPublication } from './evidence.ts';
import { compatibility, registry, repository } from './published.ts';
import { imageTag, PINNED, pins, run } from './release.ts';
import { type Comparison, recoveryTable } from './resilience-report.ts';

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

export function releaseBody(tag: string, index: ImageIndex, tested: Record<'amd64' | 'arm64', string>, file: string, origin: Origin,
  recovery?: string, evidence: string[] = []) {
  assert.match(index.digest, digest);
  assert.equal(index.manifests.length, 2);
  for (const arch of ['amd64', 'arm64'] as const) {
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
  const results: string[] = [];
  if (recovery !== undefined) {
    const reports: Comparison[] = JSON.parse(recovery);
    assert.deepEqual(reports.map(report => report.architecture), ['amd64', 'arm64']);
    for (const report of reports) {
      assert.equal(report.images.bun.reference, 'medbun:' + tag);
      results.push(recoveryTable(report, report.architecture, testedPins, tested[report.architecture]), '');
    }
    results.push('[Read the recovery reports](' + source + '/docs/resilience.md) · Download `recovery.json` below.', '');
  }
  return [
    'Pin `' + registry + '@' + index.digest + '` for Linux AMD64 and ARM64.', '',
    '[Compatibility and rollback checks](' + repo + '/actions/runs/' + origin.id + ') · ' +
    '[Changelog](' + source + '/CHANGELOG.md) · [Staging guide](' + source + '/docs/migration.md)', '',
    ...evidence, ...results,
    '```json', JSON.stringify(compatibility(testedPins, registry + '@' + index.digest, tested, origin.id), null, 2), '```', '',
    '```', ...file.split('\n').filter(line => /^ARG [A-Z0-9_]+=/.test(line)), '```',
  ].join('\n');
}

export function nextStep(tag: string, notes: Notes | undefined, body: string, sha: string, assets: ReadonlyMap<string, string>) {
  if (!notes) return 'create';
  assert.ok(notes.tag_name === tag && notes.target_commitish === sha && !notes.prerelease &&
    [body, body.replace(/```json\n[^]+?\n```\n\n/, '')].includes(notes.body.replaceAll('\r\n', '\n').trim()),
    'Refusing to change conflicting release metadata');
  const missing = new Set(assets.keys());
  for (const asset of notes.assets) {
    assert.ok(assets.has(asset.name), 'Unexpected release asset ' + asset.name);
    assert.ok(missing.delete(asset.name), 'Duplicate release asset ' + asset.name);
    assert.equal(asset.digest, assets.get(asset.name), 'Conflicting release asset ' + asset.name);
  }
  const [name] = missing;
  if (name) {
    assert.ok(notes.draft, 'Published release is missing ' + name);
    return name;
  }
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
    const reportPath = join(directory, 'recovery.json');
    const recovery = existsSync(reportPath) ? readFileSync(reportPath, 'utf8') : undefined;
    if (tested.evidenceVersion === 1) assert.ok(recovery, 'Missing recovery.json for signed release');
    const evidence = verifyPublication(directory, tag, index.digest, tested, origin, command);
    const body = releaseBody(tag, index, tested, file, origin, recovery, evidence.lines);
    const files = ['Dockerfile', ...(recovery === undefined ? [] : ['recovery.json']), ...evidence.files];
    const assets = new Map(files.map(name => [
      name, 'sha256:' + Bun.CryptoHasher.hash('sha256', readFileSync(join(directory, name)), 'hex'),
    ]));
    const release = (action: string, ...rest: string[]) =>
      command(['gh', 'release', action, tag, '--repo', repository, ...rest], 60_000);
    const order = ['create', ...files, 'publish', 'done'];
    let lastWrite = -1;
    let retries = 0;
    for (;;) {
      const all: Notes[] = JSON.parse(command(['gh', 'api', '--paginate', '--slurp',
        'repos/' + repository + '/releases?per_page=100'], 60_000)).flat();
      const matches: Notes[] = all.filter(n => n.tag_name === tag);
      assert.ok(matches.length <= 1, 'Multiple releases for ' + tag);
      const step = nextStep(tag, matches[0], body, origin.head_sha, assets);
      const position = order.indexOf(step);
      if (position <= lastWrite) {
        assert.ok(retries < 5, 'Release did not converge after ' + order[lastWrite] + ' for ' + tag);
        delay(500 * 2 ** retries++);
        continue;
      }
      console.log(tag, step);
      if (step === 'done') break;
      if (step === 'create') release('create', '--target', origin.head_sha, '--title', 'Medbun ' + tag, '--notes', body, '--draft');
      if (assets.has(step)) release('upload', join(directory, step));
      if (step === 'publish') release('edit', '--draft=false', '--latest=false');
      lastWrite = position;
      retries = 0;
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

if (import.meta.main) reconcile(Bun.env.TAG ?? '');
