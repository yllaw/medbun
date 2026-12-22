import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { registry, repository } from './published.ts';
import { pins, run } from './release.ts';
import { type Comparison, platformDigest, recoveryTable } from './resilience-report.ts';

const architectures = ['amd64', 'arm64'] as const;
const digest = /^sha256:[a-f0-9]{64}$/;
const workflow = repository + '/.github/workflows/release.yml';
const bundles = ['images.json', 'evidence.sigstore.json', 'provenance.sigstore.json',
  ...architectures.flatMap(arch => [`sbom-${arch}.spdx.json`, `sbom-${arch}.sigstore.json`])];

type Build = { job: number; attempt: number; archive: string; id: string };
type Evidence = {
  evidenceVersion: 1;
  tag: string;
  index: string;
  commit: string;
  run: number;
  builds: Record<'amd64' | 'arm64', Build>;
  amd64: string;
  arm64: string;
};

function positive(n: number) {
  assert.ok(Number.isSafeInteger(n) && n > 0, 'Expected a positive job, run or attempt number');
}

export function verifyPublication(directory: string, tag: string, index: string, tested: Evidence | { amd64: string; arm64: string },
  origin: { id: number; head_sha: string }, command = run) {
  const path = (name: string) => join(directory, name);
  if (!('evidenceVersion' in tested)) {
    assert.deepEqual(Object.keys(tested).sort(), architectures, 'Unexpected legacy publication');
    assert.ok(!bundles.slice(1).some(name => existsSync(path(name))), 'Unsigned publication with signed assets');
    return { files: [], lines: [] };
  }
  assert.equal(tested.evidenceVersion, 1, 'Unsupported evidence version');
  assert.equal(tested.tag, tag);
  assert.equal(tested.index, index);
  assert.match(index, digest);
  assert.equal(tested.commit, origin.head_sha);
  assert.match(origin.head_sha, /^[0-9a-f]{40}$/);
  assert.equal(tested.run, origin.id);
  positive(origin.id);
  const verify = (subject: string, bundle: string, ...options: string[]) => command([
    'gh', 'attestation', 'verify', subject, '--bundle', path(bundle), '--repo', repository,
    '--signer-workflow', workflow, '--source-ref', 'refs/heads/main', '--source-digest', origin.head_sha,
    '--deny-self-hosted-runners', ...options,
  ], 90_000);
  const repo = 'https://github.com/' + repository;
  const runUrl = repo + '/actions/runs/' + origin.id;
  const invocation = ['--format', 'json', '--jq', '.[].verificationResult.statement.predicate.runDetails.metadata.invocationId'];
  const signedRun = verify('oci://' + registry + '@' + index, 'provenance.sigstore.json', ...invocation);
  const prefix = runUrl + '/attempts/';
  assert.ok(signedRun.startsWith(prefix) && /^[1-9]\d*$/.test(signedRun.slice(prefix.length)),
    'Index provenance belongs to a different release run');
  for (const file of ['images.json', 'Dockerfile', 'recovery.json']) {
    assert.equal(verify(path(file), 'evidence.sigstore.json', ...invocation), signedRun, 'Mismatched signing attempt for ' + file);
  }
  const lines = [
    '### Release evidence', '',
    'The release uses the tested image archives without rebuilding them. Each job ran native, rollback, FHIR, smoke and telemetry checks.',
    'See the PostgreSQL tables below for the outcome of each trial.', '',
    '| Linux | Compatibility job | Published manifest | Signed SPDX inventory |',
    '| --- | --- | --- | --- |',
  ];
  const reports: Comparison[] = JSON.parse(readFileSync(path('recovery.json'), 'utf8'));
  assert.deepEqual(reports.map(r => r.architecture), architectures);
  assert.notEqual(tested.amd64, tested.arm64);
  assert.notEqual(tested.builds.amd64.job, tested.builds.arm64.job);
  assert.notEqual(tested.builds.amd64.id, tested.builds.arm64.id);
  assert.notEqual(tested.builds.amd64.archive, tested.builds.arm64.archive);
  for (const { architecture: arch, images } of reports) {
    const build: Build = tested.builds[arch];
    positive(build.job);
    positive(build.attempt);
    assert.ok(build.attempt <= Number(signedRun.slice(prefix.length)), 'Build attempt follows signing');
    assert.match(build.archive, /^[0-9a-f]{64}$/);
    assert.match(build.id, digest);
    assert.equal(build.id, images.bun.id);
    assert.equal(images.bun.reference, 'medbun:' + tag);
    assert.match(tested[arch], digest);
    assert.equal(images.bun.manifest, tested[arch]);
    const file = `sbom-${arch}.spdx.json`;
    const sbom = JSON.parse(readFileSync(path(file), 'utf8'));
    assert.equal(sbom.spdxVersion, 'SPDX-2.3');
    assert.ok(Array.isArray(sbom.packages) && sbom.packages.length > 1, 'Empty inventory');
    const roots = sbom.packages.filter((p: { primaryPackagePurpose?: string }) => p.primaryPackagePurpose === 'CONTAINER');
    assert.equal(roots.length, 1);
    assert.equal(roots[0].name, registry);
    assert.equal(roots[0].versionInfo, build.id, 'SBOM belongs to a different tested image');
    const signed = verify('oci://' + registry + '@' + tested[arch], `sbom-${arch}.sigstore.json`,
      '--predicate-type', 'https://spdx.dev/Document/v2.3', '--format', 'json', '--jq', '.[].verificationResult.statement.predicate');
    assert.ok(Bun.deepEquals(JSON.parse(signed), sbom), 'Signed SBOM differs from ' + file);
    const job = runUrl + '/job/' + build.job;
    const asset = repo + '/releases/download/' + tag + '/' + file;
    lines.push(`| ${arch} | [Attempt ${build.attempt}](${job}) | \`${tested[arch]}\` | [${file}](${asset}) |`);
  }
  lines.push('', 'Release jobs do not cover mixed replicas, worker retry handoffs, live AWS or production traffic.', '',
    '[Verify the signed index, SBOMs and results](' + repo + '/blob/' + origin.head_sha + '/docs/release-evidence.md)', '');
  return { files: bundles, lines };
}

export function verifyEvidence(reference: string, directory: string, expected?: { tag: string; commit: string; run: number },
  command = run) {
  assert.ok(reference.startsWith(registry + '@'), 'Expected a Medbun index reference');
  const index = reference.slice(registry.length + 1);
  assert.match(index, digest);
  const read = (file: string) => readFileSync(join(directory, file), 'utf8');
  const images: Evidence = JSON.parse(read('images.json'));
  assert.equal(images.evidenceVersion, 1, 'This release lacks signed evidence');
  const { tag, commit, run: id } = expected ?? images;
  verifyPublication(directory, tag, index, images, { id, head_sha: commit }, command);
  const published = JSON.parse(command(['docker', 'buildx', 'imagetools', 'inspect', reference, '--format', '{{json .Manifest}}'], 60_000));
  assert.equal(published.manifests.length, 2);
  const build = pins(read('Dockerfile'));
  const version = (image: string) => image.split(':')[1].split('@')[0];
  assert.equal(tag, `${version(build.MEDPLUM_IMAGE)}-bun${version(build.BUN_IMAGE)}-r${build.MEDBUN_REVISION}`);
  const reports: Comparison[] = JSON.parse(read('recovery.json'));
  for (const report of reports) {
    const arch = report.architecture;
    assert.equal(platformDigest(published, reference, arch), images[arch]);
    recoveryTable(report, arch, build, images[arch]);
  }
  return images;
}

if (import.meta.main) {
  const [reference, directory, tag, commit, id] = Bun.argv.slice(2);
  assert.ok([4, 7].includes(Bun.argv.length), 'Usage: bun evidence.ts IMAGE@sha256:… RELEASE_DIRECTORY [TAG COMMIT RUN_ID]');
  const images = verifyEvidence(reference, resolve(directory), tag ? { tag, commit, run: Number(id) } : undefined);
  console.log('Verified ' + reference);
  for (const arch of architectures) console.log(`linux/${arch} ${images[arch]}`);
}
