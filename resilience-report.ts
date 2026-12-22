import assert from 'node:assert/strict';
import type { PINNED } from './release.ts';
import { type ProcessReport, verifyProcess } from './resilience-supervision.ts';

const digest = /^sha256:[a-f0-9]{64}$/;
export const trials = [
  ['bun', 'strict'], ['node', 'strict'], ['bun', 'supervised'], ['node', 'supervised'],
] as const;

type Traffic = {
  service: string;
  encoding: string;
  passed: boolean;
  duringOutage: number;
  recoveryMs: number | null;
  acknowledged: number;
  ambiguous: number;
  verifiedWrites?: number;
  ambiguousFound?: number;
  ambiguousAbsent?: number;
  verifiedTasks?: number;
};

type Trial = Pick<ProcessReport, 'runtime' | 'mode'> & {
  exitCode: number | null;
  process?: ProcessReport;
  traffic?: Traffic;
};

export type Comparison = {
  architecture: 'amd64' | 'arm64';
  pins: typeof PINNED;
  images: { bun: { id: string; reference: string; manifest?: string }; node: { id: string; manifest: string } };
  trials: Trial[];
};

type Index = { digest: string; manifests: { digest: string; platform: { os: string; architecture: string } }[] };

export function platformDigest(index: Index, reference: string, architecture: string) {
  assert.match(index.digest, digest);
  assert.ok(reference.endsWith('@' + index.digest), 'Unexpected registry index');
  const matches = index.manifests.filter(m => m.platform.os === 'linux' && m.platform.architecture === architecture);
  assert.equal(matches.length, 1, 'Expected one manifest for linux/' + architecture);
  assert.match(matches[0].digest, digest);
  return matches[0].digest;
}

function count(value: number | undefined) {
  assert.ok(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
  return value;
}

function row(trial: Trial, imageId: string, architecture: string) {
  const { process: server, traffic, runtime, mode } = trial;
  if (server) {
    assert.equal(server.runtime, runtime);
    assert.equal(server.mode, mode);
    assert.equal(server.imageId, imageId);
    assert.equal(server.architecture, architecture);
    assert.ok(['survived', 'exited', 'observed', 'injected', 'unknown'].includes(server.trigger));
    if (server.passed) verifyProcess(server);
  }
  if (traffic) {
    assert.equal(traffic.service, 'postgres');
    if (traffic.recoveryMs !== null) count(traffic.recoveryMs);
    count(traffic.acknowledged);
    count(traffic.ambiguous);
    if (traffic.passed) {
      assert.ok(traffic.duringOutage >= 2 && traffic.recoveryMs !== null && traffic.recoveryMs < 90_000);
      assert.ok(traffic.acknowledged >= 3 && traffic.verifiedWrites === traffic.acknowledged);
      assert.ok(traffic.verifiedTasks === 2);
      assert.equal(count(traffic.ambiguousFound) + count(traffic.ambiguousAbsent), traffic.ambiguous);
    }
  }
  const passed = trial.exitCode === 0;
  if (passed) assert.ok(server?.passed === true && traffic?.passed === true, 'Incomplete recovery evidence');
  const result = passed ? 'passed' : server && traffic ? 'failed' : 'incomplete';
  const trigger = (server?.trigger ?? 'unknown') + (server?.postgresShutdown ? ' (57P01)' : '');
  const first = traffic?.recoveryMs == null ? 'n/a' : traffic.recoveryMs + ' ms';
  const writes = traffic ? (traffic.passed ? traffic.verifiedWrites : '?') + '/' + traffic.acknowledged : 'n/a';
  const uncertain = traffic ? (traffic.passed ? traffic.ambiguousFound : '?') + '/' + traffic.ambiguous : 'n/a';
  return '| ' + [runtime, mode, result, trigger, first, writes, uncertain].join(' | ') + ' |';
}

export function recoveryTable(report: Comparison, arch: string, pins: typeof PINNED, published?: string) {
  assert.equal(report.architecture, arch);
  assert.deepEqual(report.pins, pins);
  const { bun, node } = report.images;
  for (const value of [bun.id, node.id, node.manifest]) assert.match(value, digest);
  assert.notEqual(bun.id, node.id);
  if (published) {
    assert.match(published, digest);
    assert.equal(bun.manifest, published, 'Recovery manifest differs from the published image');
  }
  const manifest = published ?? bun.manifest;
  if (manifest) assert.match(manifest, digest);
  assert.deepEqual(report.trials.map(t => [t.runtime, t.mode]), trials);
  const encodings = new Set(report.trials.flatMap(t => t.traffic ? [t.traffic.encoding] : []));
  assert.ok(encodings.size <= 1, 'Mixed Binary encodings');
  const rows = report.trials.map(t => row(t, report.images[t.runtime].id, arch));
  return [
    '### PostgreSQL recovery on Linux ' + arch.toUpperCase(), '',
    '- Bun ' + (manifest ? 'manifest' : 'local build ID') + ' `' + (manifest ?? bun.id) + '`',
    '- Node manifest `' + node.manifest + '`', '',
    '| Image | Policy | Result | Process | First write | Verified/acknowledged | Found/ambiguous |',
    '| --- | --- | --- | --- | ---: | ---: | ---: |', ...rows, '',
    'Injected means the test forced an exit. A question mark means verification did not finish.',
  ].join('\n');
}
