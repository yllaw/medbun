import { expect, test } from 'bun:test';
import { IMAGE, PINNED } from './release.ts';
import { type Comparison, platformDigest, recoveryTable, trials } from './resilience-report.ts';

const sha = (digit: string) => 'sha256:' + digit.repeat(64);
const images = { bun: { id: sha('a'), reference: IMAGE }, node: { id: sha('b'), manifest: sha('c') } };

function report(): Comparison {
  return {
    architecture: 'arm64', pins: PINNED, images,
    trials: trials.map(([runtime, mode]) => {
      const injected = mode === 'supervised';
      const failed = runtime === 'node' && !injected;
      return {
        runtime, mode, exitCode: failed ? 1 : 0,
        process: {
          runtime, mode, imageId: images[runtime].id, architecture: 'arm64', container: 'server',
          passed: !failed, trigger: failed ? 'exited' : injected ? 'injected' : 'survived',
          startedAt: '2026-12-21T00:00:00Z', restartedAt: injected ? '2026-12-21T00:00:02Z' : undefined,
          exitCodes: failed ? [1] : injected ? [140] : [], restarts: injected ? 1 : 0, postgresShutdown: failed,
          exitTimes: injected || failed ? ['2026-12-21T00:00:01Z'] : [],
        },
        traffic: { service: 'postgres', encoding: 'br', duringOutage: 3, passed: !failed,
          recoveryMs: failed ? null : 120, acknowledged: 5, ambiguous: 3, ...failed ? {} : {
            verifiedWrites: 5, ambiguousFound: 1, ambiguousAbsent: 2, verifiedTasks: 2,
          } },
      };
    }),
  };
}

test('publish failed strict recovery separately from a forced restart on the same image', () => {
  const result = recoveryTable(report(), 'arm64', PINNED);
  expect(result).toContain('Bun local build ID');
  expect(result).toContain('bun | strict | passed | survived | 120 ms | 5/5 | 1/3');
  expect(result).toContain('node | strict | failed | exited (57P01) | n/a | ?/5 | ?/3');
  expect(result).toContain('node | supervised | passed | injected');
});

test('never report a pass with unrelated, missing or inconsistent evidence', () => {
  for (const change of [
    { process: undefined }, { traffic: undefined }, { runtime: 'node' as const },
    { process: report().trials[1].process }, { traffic: { ...report().trials[0].traffic!, verifiedWrites: 4 } },
    { traffic: { ...report().trials[0].traffic!, ambiguousFound: 3 } },
    { traffic: { ...report().trials[0].traffic!, recoveryMs: 90_001 } },
  ]) {
    const data = report();
    Object.assign(data.trials[0], change);
    expect(() => recoveryTable(data, 'arm64', PINNED)).toThrow();
  }
});

test('use only a unique matching platform in the selected index', () => {
  const entry = { platform: { os: 'linux', architecture: 'arm64' }, digest: sha('2') };
  const index = { digest: sha('1'), manifests: [entry] };
  const ref = 'example@' + index.digest;
  expect(platformDigest(index, ref, 'arm64')).toBe(entry.digest);
  expect(() => platformDigest(index, ref, 'amd64')).toThrow();
  expect(() => platformDigest(index, 'example@' + sha('3'), 'arm64')).toThrow();
  expect(() => platformDigest({ ...index, manifests: [entry, entry] }, ref, 'arm64')).toThrow();
});
