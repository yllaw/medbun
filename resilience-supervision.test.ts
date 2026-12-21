import { expect, test } from 'bun:test';
import { IMAGE, NODE_IMAGE } from './release.ts';
import { verifySupervision } from './resilience-supervision.ts';

const observed = {
  trigger: 'observed', container: 'server', startedAt: '2026-12-20T00:00:00Z', restartedAt: '2026-12-20T00:00:01Z',
  restarts: 1, exitCodes: [1], postgresShutdown: true,
} as const;

test('Docker restarts after either an administrative shutdown or an injected exit', () => {
  verifySupervision(observed);
  verifySupervision({ ...observed, trigger: 'injected', exitCodes: [140, 1], restarts: 2, postgresShutdown: false });
});

test('reject missing or unrelated exits and inconsistent Docker restart evidence', () => {
  for (const changes of [
    { restarts: 0, exitCodes: [] }, { exitCodes: [] }, { restarts: 2 },
    { restarts: 11, exitCodes: Array(11).fill(1) }, { restartedAt: observed.startedAt },
    { exitCodes: [0] }, { exitCodes: [137] }, { exitCodes: [140] }, { exitCodes: [1, 137], restarts: 2 },
    { postgresShutdown: false }, { trigger: 'injected' as const },
  ]) {
    expect(() => verifySupervision({ ...observed, ...changes })).toThrow();
  }
});

test('the supervised Compose overlay changes only server init and the restart policy', () => {
  function render(supervised: boolean) {
    const result = Bun.spawnSync(['docker', 'compose', '-p', 'recovery-test',
      '-f', 'compose.yaml', '-f', 'compose.rollback.yaml', '-f', 'examples/compose.medbun.yaml',
      '-f', 'compose.resilience.yaml', ...(supervised ? ['-f', 'examples/compose.supervised.yaml'] : []),
      'config', '--format', 'json'], {
      env: { ...Bun.env, ROLLBACK_NODE_IMAGE: NODE_IMAGE, MEDBUN_IMAGE: IMAGE,
        ROLLBACK_STORAGE: '/tmp/storage', RESILIENCE_EVIDENCE: '/tmp/evidence' },
    });
    expect(result.success, result.stderr.toString()).toBeTrue();
    return JSON.parse(result.stdout.toString());
  }
  const original = render(false);
  expect(original.services.traffic.environment.BUN_CONFIG_DNS_TIME_TO_LIVE_SECONDS).toBe('1');
  const server = original.services['medplum-server'];
  expect(server.restart).toBeUndefined();
  Object.assign(server, { init: true, restart: 'on-failure:10' });
  expect(render(true)).toEqual(original);
});
