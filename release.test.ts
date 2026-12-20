import { expect, test } from 'bun:test';
import { mkdtempDisposableSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BUN_VERSION, checkLabels, checkServerVersion, imageTag, MEDBUN_REVISION, PINNED, pins, releaseRefs, selectTag, sync } from './release.ts';

const commit = 'c'.repeat(40);
const refs = `${'a'.repeat(40)}\trefs/tags/v5.9.8
${commit}\trefs/tags/v5.10.0^{}
${'b'.repeat(40)}\trefs/tags/v5.10.0
${'d'.repeat(40)}\trefs/tags/v6.0.0-rc.1
${'e'.repeat(40)}\trefs/tags/latest`;
const digest = 'sha256:' + 'f'.repeat(64);
const base = `ARG MEDBUN_REVISION=12
ARG BUN_IMAGE=oven/bun:1.5.0@sha256:${'1'.repeat(64)}
ARG MEDPLUM_IMAGE=medplum/medplum-server:5.9.8@sha256:${'2'.repeat(64)}
ARG MEDPLUM_COMMIT=${'a'.repeat(40)}
ARG MEDPLUM_SHA256=${'3'.repeat(64)}
FROM \${MEDPLUM_IMAGE} AS upstream
ARG MEDPLUM_COMMIT
`;

function fixture() {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'medbun-release-'));
  const file = join(dir.path, 'Dockerfile');
  writeFileSync(file, base);
  return { file, [Symbol.dispose]: () => dir.remove() };
}

function archive(version = '5.10.0', name = '@medplum/server') {
  return new Bun.Archive({
    [`medplum-${commit}/packages/server/package.json`]: JSON.stringify({ name, version }),
  }, { compress: 'gzip' }).bytes();
}

const source = await archive();
const resolve = {
  releaseRefs: async () => refs,
  imageDigest: () => digest,
  download: async () => new Response(source),
};

test('stable tags use numeric ordering and annotated tags use the peeled commit', () => {
  expect(selectTag(refs)).toEqual({ version: '5.10.0', commit });
  expect(selectTag(refs, '5.9.8')).toEqual({ version: '5.9.8', commit: 'a'.repeat(40) });
});

test('temporary failures retry tag lookup before selecting a release', async () => {
  let attempts = 0;
  const result = await releaseRefs(() => {
    if (++attempts < 3) throw new Error('lookup timed out');
    return refs;
  }, async () => {});
  expect(attempts).toBe(3);
  expect(selectTag(result)).toEqual({ version: '5.10.0', commit });
});

test('an unreachable remote leaves all pins unchanged after three attempts', async () => {
  using dockerfile = fixture();
  let attempts = 0;
  const unreachable = () => releaseRefs(() => {
    attempts++;
    throw new Error('offline');
  }, async () => {});
  await expect(sync(undefined, dockerfile.file, { ...resolve, releaseRefs: unreachable })).rejects.toThrow('offline');
  expect(attempts).toBe(3);
  expect(await Bun.file(dockerfile.file).text()).toBe(base);
});

test('server version matches both the release and source commit', () => {
  for (const value of ['5.10.0-ccccccc', '5.10.0-cccccccc']) {
    checkServerVersion(value, '5.10.0', commit);
  }
  for (const value of ['5.9.8-ccccccc', '5.10.0-abcdef0', '5.10.0-c', '5.10.0']) {
    expect(() => checkServerVersion(value, '5.10.0', commit)).toThrow();
  }
});

test('the packaging revision is independent of both upstream versions', () => {
  expect(imageTag('5.3.1')).toBe(`5.3.1-bun${BUN_VERSION}-r${MEDBUN_REVISION}`);
  expect(pins(base).MEDBUN_REVISION).toBe('12');
  for (const revision of ['', '0', '-1', '1.5', '01', 'a', '1 ']) {
    expect(() => pins(base.replace('REVISION=12', 'REVISION=' + revision))).toThrow();
  }
});

test('an image must match both upstream pins and the packaging revision', () => {
  const labels = {
    'org.opencontainers.image.base.name': PINNED.MEDPLUM_IMAGE,
    'org.opencontainers.image.revision': PINNED.MEDPLUM_COMMIT,
    'io.medbun.bun': PINNED.BUN_IMAGE,
    'io.medbun.revision': MEDBUN_REVISION,
  };
  checkLabels(labels);
  expect(() => checkLabels({ ...labels, 'io.medbun.revision': '' })).toThrow();
  for (const key of Object.keys(labels)) {
    expect(() => checkLabels({ ...labels, [key]: 'wrong' })).toThrow();
  }
});

test('missing tags, prereleases and malformed Git objects are rejected', () => {
  for (const version of ['6.0.0-rc.1', '6.0.0']) expect(() => selectTag(refs, version)).toThrow();
  for (const invalid of ['', 'bad refs/tags/v1.2.3']) expect(() => selectTag(invalid)).toThrow();
});

test('sync updates only Medplum pins and leaves a matching file untouched', async () => {
  using dockerfile = fixture();
  const expected = base.replace('5.9.8', '5.10.0').replace('sha256:' + '2'.repeat(64), digest)
    .replace('a'.repeat(40), commit).replace('3'.repeat(64), Bun.SHA256.hash(source, 'hex'));
  await sync(undefined, dockerfile.file, resolve);
  expect(await Bun.file(dockerfile.file).text()).toBe(expected);
  const before = statSync(dockerfile.file, { bigint: true });
  await sync('5.10.0', dockerfile.file, resolve);
  const after = statSync(dockerfile.file, { bigint: true });
  expect(after.ino).toBe(before.ino);
  expect(after.mtimeNs).toBe(before.mtimeNs);
});

test('bad digests, wrong package versions and wrong package names preserve the Dockerfile', async () => {
  using dockerfile = fixture();
  for (const failure of [
    { imageDigest: () => 'bad' },
    { download: async () => new Response(await archive('5.9.9')) },
    { download: async () => new Response(await archive('5.10.0', 'other')) },
  ]) {
    await expect(sync(undefined, dockerfile.file, { ...resolve, ...failure })).rejects.toThrow();
    expect(await Bun.file(dockerfile.file).text()).toBe(base);
  }
});

test('sync preserves concurrent Dockerfile changes', async () => {
  using dockerfile = fixture();
  const changed = base + 'USER 1000\n';
  await expect(sync(undefined, dockerfile.file, {
    ...resolve,
    download: async () => {
      await Bun.write(dockerfile.file, changed);
      return new Response(source);
    },
  })).rejects.toThrow('changed');
  expect(await Bun.file(dockerfile.file).text()).toBe(changed);
});

test('pins reject a missing or duplicate global argument', () => {
  expect(() => pins(base.replace('ARG MEDPLUM_COMMIT=', '# '))).toThrow();
  expect(() => pins(base.split('\n')[0] + '\n' + base)).toThrow();
});
