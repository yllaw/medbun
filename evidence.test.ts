import { afterEach, expect, test } from 'bun:test';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { verifyEvidence, verifyPublication } from './evidence.ts';
import { publishedImage, registry, repository, tag } from './published.ts';
import { releaseBody } from './reconcile.ts';
import { PINNED, ROOT } from './release.ts';
import { trials } from './resilience-report.ts';

const digest = (digit: string) => 'sha256:' + digit.repeat(64);
const archs = ['amd64', 'arm64'] as const;
const origin = { id: 42, head_sha: 'a'.repeat(40), head_branch: 'main', path: '.github/workflows/release.yml', event: 'schedule' };
const invocation = 'https://github.com/yllaw/medbun/actions/runs/42/attempts/2';
const reference = registry + '@' + digest('c');
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'medbun-evidence-'));
  directories.push(directory);
  const path = (file: string) => join(directory, file);
  const write = (file: string, data: unknown) => writeFileSync(path(file), JSON.stringify(data));
  const images = {
    evidenceVersion: 1 as const, tag, index: digest('c'), run: origin.id, commit: origin.head_sha,
    amd64: digest('a'), arm64: digest('b'),
    builds: {
      amd64: { job: 40, attempt: 1, archive: '4'.repeat(64), id: digest('1') },
      arm64: { job: 41, attempt: 2, archive: '5'.repeat(64), id: digest('2') },
    },
  };
  const index = { digest: images.index, manifests: archs.map(architecture => ({
    digest: images[architecture], platform: { os: 'linux', architecture },
  })) };
  const reports = archs.map(architecture => ({
    architecture, pins: PINNED,
    images: {
      bun: { id: images.builds[architecture].id, reference: 'medbun:' + tag, manifest: images[architecture] },
      node: { id: digest('7'), manifest: digest('8') },
    },
    trials: trials.map(([runtime, mode]) => ({ runtime, mode, exitCode: 1 })),
  }));
  const sbom = (arch: typeof archs[number]) => ({
    spdxVersion: 'SPDX-2.3', packages: [
      { primaryPackagePurpose: 'CONTAINER', name: registry, versionInfo: images.builds[arch].id }, { name: 'bun' },
    ],
  });
  copyFileSync(join(ROOT, 'Dockerfile'), path('Dockerfile'));
  write('images.json', images);
  write('recovery.json', reports);
  for (const arch of archs) write(`sbom-${arch}.spdx.json`, sbom(arch));

  const verified: string[] = [];
  const command = (args: string[]) => {
    if (args[0] === 'docker') {
      expect(args.slice(1, 5)).toEqual(['buildx', 'imagetools', 'inspect', reference]);
      return JSON.stringify(index);
    }
    expect(args.slice(0, 3)).toEqual(['gh', 'attestation', 'verify']);
    const flag = (name: string) => args[args.indexOf(name) + 1];
    expect(flag('--repo')).toBe(repository);
    expect(flag('--signer-workflow')).toBe(repository + '/' + origin.path);
    expect(flag('--source-ref')).toBe('refs/heads/main');
    expect(flag('--source-digest')).toBe(origin.head_sha);
    expect(args).toContain('--deny-self-hosted-runners');
    const subject = args[3];
    const bundle = basename(flag('--bundle'));
    verified.push(subject);
    for (const arch of archs) {
      if (bundle !== `sbom-${arch}.sigstore.json`) continue;
      expect(subject).toBe('oci://' + registry + '@' + images[arch]);
      expect(flag('--predicate-type')).toBe('https://spdx.dev/Document/v2.3');
      return JSON.stringify(sbom(arch));
    }
    expect(bundle).toBe(subject.startsWith('oci:') ? 'provenance.sigstore.json' : 'evidence.sigstore.json');
    return invocation;
  };
  const verify = () => verifyEvidence(reference, directory, undefined, command);
  return { path, write, images, index, reports, verify, command, verified, sbom, directory };
}

test('verify the index, exact release files and both signed inventories without a deployment', () => {
  const { directory, path, verify, images, index, verified, command } = fixture();
  expect(verify()).toEqual(images);
  expect(verified).toEqual(['oci://' + reference, path('images.json'), path('Dockerfile'), path('recovery.json'),
    'oci://' + registry + '@' + images.amd64, 'oci://' + registry + '@' + images.arm64]);
  const { files, lines } = verifyPublication(directory, tag, images.index, images, origin, command);
  const read = (file: string) => readFileSync(path(file), 'utf8');
  const body = releaseBody(tag, index, images, read('Dockerfile'), origin, read('recovery.json'), lines);
  expect(publishedImage({ body, tag_name: tag, draft: false, prerelease: false })).toBe(reference);
  expect(body).toContain('[Attempt 1](https://github.com/yllaw/medbun/actions/runs/42/job/40)');
  expect(body).toContain('[Attempt 2](https://github.com/yllaw/medbun/actions/runs/42/job/41)');
  expect(body).toContain('live AWS');
  expect(files).toHaveLength(7);
});

test('reject the wrong index, a substituted platform and verification failures', () => {
  const { index, verify, directory, command } = fixture();
  for (const ref of [registry + ':' + tag, registry + '@' + digest('d'), 'example.org/test@' + digest('c')]) {
    expect(() => verifyEvidence(ref, directory, undefined, command)).toThrow();
  }
  index.manifests[0].digest = digest('9');
  expect(verify).toThrow();
  for (const invalid of ['provenance.sigstore.json', 'evidence.sigstore.json', 'sbom-amd64.sigstore.json', 'sbom-arm64.sigstore.json']) {
    expect(() => verifyEvidence(reference, directory, undefined, args => {
      if (args.includes(join(directory, invalid))) throw new Error('Verification failed');
      return command(args);
    })).toThrow('Verification failed');
  }
});

test('reject missing evidence, foreign runs and mixed signing attempts', () => {
  const { directory, write, images, verify, command } = fixture();
  for (const subject of ['oci://' + reference, join(directory, 'recovery.json')]) {
    expect(() => verifyEvidence(reference, directory, undefined, args =>
      args[3] === subject ? invocation.replace('42/', '43/') : command(args))).toThrow();
  }
  expect(() => verifyEvidence(reference, directory, undefined, args =>
    args[3] === 'oci://' + reference ? invocation + '/extra/2' : command(args))).toThrow('different release run');
  images.builds.arm64.attempt = 3;
  write('images.json', images);
  expect(verify).toThrow('Build attempt follows signing');
  const legacy = { amd64: images.amd64, arm64: images.arm64 };
  expect(() => verifyPublication(directory, tag, images.index, legacy, origin, command)).toThrow('Unsigned publication');
  for (const change of [legacy, { ...images, evidenceVersion: 2 }, { ...images, run: 0 }, { ...images, commit: 'invalid' }]) {
    write('images.json', change);
    expect(verify).toThrow();
  }
});

test('reject swapped or edited SPDX inventories and unrelated recovery reports', () => {
  const { write, verify, sbom, reports } = fixture();
  write('sbom-amd64.spdx.json', sbom('arm64'));
  expect(verify).toThrow('different tested image');
  const edited = sbom('amd64');
  edited.packages[1].name = 'changed';
  write('sbom-amd64.spdx.json', edited);
  expect(verify).toThrow('Signed SBOM differs');
  write('sbom-amd64.spdx.json', sbom('amd64'));
  reports[1].images.bun.id = digest('3');
  write('recovery.json', reports);
  expect(verify).toThrow();
});
