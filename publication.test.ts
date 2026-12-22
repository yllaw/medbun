import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { publishedImage, registry, tag, verifyImage } from './published.ts';
import { nextStep, reconcile, releaseBody, selectRun } from './reconcile.ts';
import { PINNED, ROOT } from './release.ts';
import { type Comparison, trials } from './resilience-report.ts';

const origin = { id: 17, path: '.github/workflows/release.yml', head_sha: 'a'.repeat(40), head_branch: 'main', event: 'schedule' };
const artifact = { expired: false, workflow_run: { ...origin, repository_id: 1, head_repository_id: 1 } };
const file = readFileSync(join(ROOT, 'Dockerfile'), 'utf8');
const tested = { amd64: 'sha256:' + 'a'.repeat(64), arm64: 'sha256:' + 'b'.repeat(64) };
const index = {
  digest: 'sha256:' + 'c'.repeat(64),
  manifests: Object.entries(tested).map(([architecture, digest]) => ({ digest, platform: { architecture, os: 'linux' } })),
};
const body = releaseBody(tag, index, tested, file, origin);
const notes = { body, tag_name: tag, target_commitish: origin.head_sha, draft: false, prerelease: false };
const reference = registry + '@' + index.digest;

function publication({ interrupt = false, recovery }: { interrupt?: boolean; recovery?: string } = {}) {
  const expected = releaseBody(tag, index, tested, file, origin, recovery);
  const changes: string[] = [];
  const assets: { name: string; digest: string }[] = [];
  const releases: (typeof notes & { assets: typeof assets })[] = [];
  const command = (args: string[]) => {
    const [program, action, subcommand] = args;
    if (program === 'git' && action === 'ls-remote') return '';
    if (program === 'docker' && args.slice(1, 4).join(' ') === 'buildx imagetools inspect') {
      expect(args[4]).toBe(registry + ':' + tag);
      return JSON.stringify(index);
    }
    if (program !== 'gh') throw new Error('Unexpected program');
    if (action === 'api') {
      if (subcommand.endsWith('name=publication-' + tag)) return JSON.stringify({ artifacts: [artifact] });
      if (subcommand.endsWith('actions/runs/17')) return JSON.stringify(origin);
      if (args.at(-1)?.endsWith('/releases?per_page=100')) return JSON.stringify([releases]);
    }
    if (action === 'run' && subcommand === 'download') {
      expect(args[3]).toBe('17');
      const dir = args[args.indexOf('-D') + 1];
      writeFileSync(join(dir, 'Dockerfile'), file);
      writeFileSync(join(dir, 'images.json'), JSON.stringify(tested));
      if (recovery) writeFileSync(join(dir, 'recovery.json'), recovery);
      return '';
    }
    if (action !== 'release' || args[3] !== tag) throw new Error('Unexpected command');
    if (subcommand === 'create') {
      expect(args).toContain('--draft');
      expect(args[args.indexOf('--target') + 1]).toBe(origin.head_sha);
      expect(args[args.indexOf('--notes') + 1]).toBe(expected);
      releases.push({ ...notes, body: expected, draft: true, assets });
    } else if (subcommand === 'upload') {
      const content = readFileSync(args.at(-1)!, 'utf8');
      const name = basename(args.at(-1)!);
      expect(name === 'Dockerfile' ? file : recovery).toBe(content);
      assets.push({ name, digest: 'sha256:' + Bun.CryptoHasher.hash('sha256', content, 'hex') });
    } else if (subcommand === 'edit') {
      expect(args).toContain('--draft=false');
      releases[0].draft = false;
    } else throw new Error('Unexpected mutation');
    changes.push(subcommand);
    if (interrupt) throw new Error('Interrupted after ' + subcommand);
    return '';
  };
  return { command, changes, assets, releases };
}

test('resume publication after each interruption without rebuilding or pushing the image', () => {
  const { command, changes, assets, releases } = publication({ interrupt: true });
  for (const stage of ['create', 'upload', 'edit']) {
    expect(() => reconcile(tag, command)).toThrow('Interrupted after ' + stage);
  }
  reconcile(tag, command);
  reconcile(tag, command);
  expect(changes).toEqual(['create', 'upload', 'edit']);
  expect(() => reconcile(tag, args => args[0] === 'git' ? 'incorrect\trefs/tags/' + tag : command(args)))
    .toThrow('another commit');
  releases[0].body = 'conflicting metadata';
  expect(() => reconcile(tag, command)).toThrow('conflicting release');
  releases[0].body = body;
  assets[0].digest = tested.arm64;
  expect(() => reconcile(tag, command)).toThrow();
});

test('stale release listings after each write never repeat a mutation', () => {
  const { command, changes, releases } = publication();
  const stale: string[] = [];
  reconcile(tag, args => {
    if (args[1] === 'release' && !changes.includes(args[2])) stale.push('[[]]', JSON.stringify([releases]));
    if (args.at(-1)?.endsWith('/releases?per_page=100') && stale.length) return stale.shift()!;
    return command(args);
  }, () => {});
  expect(changes).toEqual(['create', 'upload', 'edit']);
  expect(releases[0].draft).toBe(false);
});

test('stop if a new draft never appears in the release list', () => {
  const { command, changes } = publication();
  expect(() => reconcile(tag, args =>
    args.at(-1)?.endsWith('/releases?per_page=100') ? '[[]]' : command(args), () => {}))
    .toThrow('Release did not converge');
  expect(changes).toEqual(['create']);
});

test('recovery requires retained evidence from the main release workflow', () => {
  for (const candidate of [{ ...artifact, expired: true }, { ...artifact, workflow_run: { ...artifact.workflow_run, head_repository_id: 2 } }]) {
    expect(() => selectRun([candidate], () => origin)).toThrow('No retained');
  }
  for (const run of [{ ...origin, event: 'pull_request' }, { ...origin, head_branch: 'other' }, { ...origin, path: 'other' }]) {
    expect(() => selectRun([artifact], () => run)).toThrow('No retained');
  }
  expect(() => releaseBody(tag, index, { ...tested, arm64: tested.amd64 }, file, origin)).toThrow();
  expect(() => releaseBody(tag, { ...index, manifests: index.manifests.slice(1) }, tested, file, origin)).toThrow();
  expect(() => releaseBody(tag, { ...index, digest: 'tag' }, tested, file, origin)).toThrow();
  expect(() => releaseBody('other', index, tested, file, origin)).toThrow();
});

test('release lookup rejects missing, ambiguous or mismatched pins', () => {
  expect(publishedImage(notes)).toBe(reference);
  for (const change of [{ draft: true }, { prerelease: true }, { tag_name: 'other' }, { body: body + body },
    { body: body.replace(index.digest, 'tag') }, { body: body.replace(PINNED.MEDPLUM_COMMIT, '0'.repeat(40)) }]) {
    expect(() => publishedImage({ ...notes, ...change })).toThrow();
  }
});

test('verify requires both the published repository digest and matching runtime labels', () => {
  const image = { digests: [reference], labels: {
    'org.opencontainers.image.base.name': PINNED.MEDPLUM_IMAGE,
    'org.opencontainers.image.revision': PINNED.MEDPLUM_COMMIT,
    'io.medbun.bun': PINNED.BUN_IMAGE,
    'io.medbun.revision': PINNED.MEDBUN_REVISION,
  } };
  verifyImage(image, reference);
  expect(() => verifyImage(image, registry + '@' + tested.amd64)).toThrow();
  expect(() => verifyImage({ ...image, labels: {} }, reference)).toThrow();
  expect(() => verifyImage({ ...image, digests: null }, reference)).toThrow();
});

test('the release publishes verified compatibility metadata and still resolves older releases', () => {
  const block = body.match(/```json\n([^]+?)\n```/);
  expect(block).toBeTruthy();
  const data = JSON.parse(block![1]);
  expect(data).toEqual({
    medplum: PINNED.MEDPLUM_IMAGE.split(':')[1].split('@')[0],
    revision: PINNED.MEDPLUM_COMMIT,
    official: PINNED.MEDPLUM_IMAGE,
    reference,
    bun: PINNED.BUN_IMAGE.split(':')[1].split('@')[0],
    platforms: tested,
    checks: { compatibility: 'passed', rollback: 'passed', run: origin.id },
  });
  expect(publishedImage({ ...notes, body: body.replace(block![0], '') })).toBe(reference);
  expect(() => publishedImage({ ...notes, body: body.replace('passed', 'failed') })).toThrow();
  expect(() => publishedImage({ ...notes, body: body.replace(tested.arm64, 'wrong') })).toThrow();
});

function comparison(architecture: 'amd64' | 'arm64'): Comparison {
  const images = {
    bun: { id: 'sha256:' + '1'.repeat(64), reference: 'medbun:' + tag, manifest: tested[architecture] },
    node: { id: 'sha256:' + '2'.repeat(64), manifest: 'sha256:' + '3'.repeat(64) },
  };
  return {
    architecture, pins: PINNED, images,
    trials: trials.map(([runtime, mode]) => ({ runtime, mode, exitCode: 1 })),
  };
}

test('release keeps both platform reports and resumes a partially uploaded draft', () => {
  const reports = [comparison('amd64'), comparison('arm64')];
  const recovery = JSON.stringify(reports);
  const { command, changes, releases, assets } = publication({ interrupt: true, recovery });
  for (const action of ['create', 'upload', 'upload', 'edit']) {
    expect(() => reconcile(tag, command)).toThrow('Interrupted after ' + action);
  }
  reconcile(tag, command);
  reconcile(tag, command);
  expect(changes).toEqual(['create', 'upload', 'upload', 'edit']);
  expect(assets.map(asset => asset.name)).toEqual(['Dockerfile', 'recovery.json']);
  expect(publishedImage(releases[0])).toBe(reference);
  for (const report of reports) {
    expect(releases[0].body).toContain('Linux ' + report.architecture.toUpperCase());
    expect(releases[0].body).toContain(report.images.node.manifest);
  }
  expect(releases[0].body).toContain('incomplete');
  assets[1].digest = tested.amd64;
  expect(() => reconcile(tag, command)).toThrow();
});

test('a signed release without recovery data cannot create a draft', () => {
  const { command, changes } = publication();
  expect(() => reconcile(tag, args => {
    const value = command(args);
    if (args[1] === 'run' && args[2] === 'download') {
      writeFileSync(join(args[args.indexOf('-D') + 1], 'images.json'), JSON.stringify({ ...tested, evidenceVersion: 1 }));
    }
    return value;
  })).toThrow('Missing recovery.json');
  expect(changes).toEqual([]);
});

test('resume a signed release with gaps only after checking every existing asset', () => {
  const names = ['Dockerfile', 'recovery.json', 'provenance.sigstore.json', 'sbom-amd64.spdx.json', 'sbom-arm64.spdx.json'];
  const assets = names.map(name => ({ name, digest: 'sha256:' + Bun.CryptoHasher.hash('sha256', name, 'hex') }));
  const expected = new Map(assets.map(asset => [asset.name, asset.digest]));
  const signed = releaseBody(tag, index, tested, file, origin, undefined, ['Signed provenance and SPDX inventories.', '']);
  expect(signed).toContain('Signed provenance and SPDX inventories.');
  const step = (present: typeof assets, draft = true) =>
    nextStep(tag, { ...notes, body: signed, draft, assets: present }, signed, origin.head_sha, expected);
  expect(publishedImage({ ...notes, body: signed })).toBe(reference);
  const partial = [assets[0], assets[2], assets[4]];
  expect(step(partial)).toBe('recovery.json');
  expect(step([...partial, assets[1]])).toBe('sbom-amd64.spdx.json');
  expect(step(assets)).toBe('publish');
  expect(step(assets, false)).toBe('done');
  expect(() => step(partial, false)).toThrow('Published release is missing');
  expect(() => step([...partial, assets[4]])).toThrow('Duplicate release asset');
  expect(() => step([...partial, { ...assets[1], name: 'other' }])).toThrow('Unexpected release asset');
  expect(() => step([{ ...assets[4], digest: assets[3].digest }])).toThrow('Conflicting release asset');
});

test('reject incomplete platform sets and recovery for another image or set of pins', () => {
  const amd = comparison('amd64');
  const arm = comparison('arm64');
  for (const reports of [[amd], [arm, amd], [amd, amd],
    [amd, { ...arm, pins: { ...PINNED, MEDPLUM_COMMIT: 'f'.repeat(40) } }],
    [amd, { ...arm, images: amd.images }]]) {
    expect(() => releaseBody(tag, index, tested, file, origin, JSON.stringify(reports))).toThrow();
  }
});
