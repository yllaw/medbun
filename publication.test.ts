import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { publishedImage, registry, tag, verifyImage } from './published.ts';
import { reconcile, releaseBody, selectRun } from './reconcile.ts';
import { PINNED, ROOT } from './release.ts';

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

function publication({ interrupt = false } = {}) {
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
      return '';
    }
    if (action !== 'release' || args[3] !== tag) throw new Error('Unexpected command');
    if (subcommand === 'create') {
      expect(args).toContain('--draft');
      expect(args[args.indexOf('--target') + 1]).toBe(origin.head_sha);
      expect(args[args.indexOf('--notes') + 1]).toBe(body);
      releases.push({ ...notes, draft: true, assets });
    } else if (subcommand === 'upload') {
      const content = readFileSync(args.at(-1)!, 'utf8');
      expect(content).toBe(file);
      assets.push({ name: 'Dockerfile', digest: 'sha256:' + Bun.CryptoHasher.hash('sha256', content, 'hex') });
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
