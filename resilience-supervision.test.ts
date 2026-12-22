import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IMAGE, NODE_IMAGE } from './release.ts';
import { verifyProcess, watchServer } from './resilience-supervision.ts';

const target = { runtime: 'node', mode: 'supervised', imageId: 'image', architecture: 'arm64' } as const;
const exit = '2026-12-20T00:00:00.500Z';
const observed = {
  ...target, trigger: 'observed', container: 'server', startedAt: '2026-12-20T00:00:00Z', restartedAt: '2026-12-20T00:00:01Z',
  restarts: 1, exitCodes: [1], exitTimes: [exit], postgresShutdown: true, passed: true,
} as const;

test('Docker restarts after either an administrative shutdown or an injected exit', () => {
  verifyProcess(observed);
  verifyProcess({ ...observed, trigger: 'injected', exitCodes: [140, 1], restarts: 2, postgresShutdown: false,
    exitTimes: [exit, '2026-12-20T00:00:00.950Z'] });
});

test('reject missing or unrelated exits and inconsistent Docker restart evidence', () => {
  for (const changes of [
    { restarts: 0, exitCodes: [] }, { exitCodes: [] }, { exitTimes: [] }, { restarts: 2 },
    { restarts: 11, exitCodes: Array(11).fill(1) }, { restartedAt: observed.startedAt },
    { exitCodes: [0] }, { exitCodes: [137] }, { exitCodes: [140] }, { exitCodes: [1, 137], exitTimes: [exit, exit], restarts: 2 },
    { postgresShutdown: false }, { trigger: 'injected' as const },
  ]) {
    expect(() => verifyProcess({ ...observed, ...changes })).toThrow();
  }
});

test('strict recovery requires the original process to survive without restarts', () => {
  const strict = { ...observed, mode: 'strict', trigger: 'survived', restarts: 0, exitCodes: [], exitTimes: [],
    restartedAt: undefined, postgresShutdown: false } as const;
  verifyProcess(strict);
  expect(() => verifyProcess({ ...strict, trigger: 'exited' })).toThrow();
  expect(() => verifyProcess({ ...strict, restarts: 1 })).toThrow();
  expect(() => verifyProcess({ ...strict, restartedAt: observed.restartedAt })).toThrow();
  expect(() => verifyProcess({ ...observed, mode: 'strict' })).toThrow();
});

test('a strict traffic timeout preserves the actual process exit without injecting a signal', () => {
  const evidence = mkdtempSync(join(tmpdir(), 'recovery-'));
  let running = true;
  const command = ([, action]: string[]) => {
    if (action === 'logs') return '{"msg":"Uncaught exception thrown","code":"57P01"}';
    if (action !== 'inspect') throw new Error('Unexpected command ' + action);
    return JSON.stringify({
      Id: 'server', Image: 'image', RestartCount: 0, HostConfig: { PidMode: '', RestartPolicy: { Name: 'no' } },
      Config: { Labels: { 'com.docker.compose.project': 'test', 'com.docker.compose.service': 'medplum-server' } },
      State: { OOMKilled: false, Status: running ? 'running' : 'exited', StartedAt: observed.startedAt, ExitCode: 1, FinishedAt: exit },
    });
  };
  try {
    const watcher = watchServer('server', 'test', evidence, { ...target, mode: 'strict' }, command);
    watcher.interruptIfRunning();
    running = false;
    watcher.record(false);
    expect(JSON.parse(readFileSync(join(evidence, 'process.json'), 'utf8'))).toMatchObject({
      passed: false, mode: 'strict', trigger: 'exited', finishedAt: exit, exitCodes: [1], restarts: 0, postgresShutdown: true,
    });
  } finally {
    rmSync(evidence, { recursive: true });
  }
});

test('the supervised Compose overlay changes only server init and the restart policy', () => {
  function render(engine: string, supervised: boolean) {
    const result = Bun.spawnSync(['docker', 'compose', '-p', 'recovery-test',
      '-f', 'compose.yaml', '-f', 'compose.rollback.yaml', ...(engine === 'bun' ? ['-f', 'examples/compose.medbun.yaml'] : []),
      '-f', 'compose.resilience.yaml', ...(supervised ? ['-f', 'examples/compose.supervised.yaml'] : []),
      'config', '--format', 'json'], {
      env: { ...Bun.env, ROLLBACK_NODE_IMAGE: NODE_IMAGE, MEDBUN_IMAGE: IMAGE,
        ROLLBACK_STORAGE: '/tmp/storage', RESILIENCE_EVIDENCE: '/tmp/evidence' },
    });
    expect(result.success, result.stderr.toString()).toBeTrue();
    return JSON.parse(result.stdout.toString());
  }
  for (const engine of ['bun', 'node']) {
    const original = render(engine, false);
    expect(original.services.traffic.image).toBe(IMAGE);
    expect(original.services.traffic.environment.BUN_CONFIG_DNS_TIME_TO_LIVE_SECONDS).toBe('1');
    const server = original.services['medplum-server'];
    expect(server.image).toBe(engine === 'bun' ? IMAGE : NODE_IMAGE);
    expect(server.restart).toBeUndefined();
    Object.assign(server, { init: true, restart: 'on-failure:10' });
    expect(render(engine, true)).toEqual(original);
  }
});
