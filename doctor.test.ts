import { expect, test } from 'bun:test';
import { doctor } from './medbun.ts';
import { IMAGE, MEDPLUM_VERSION, PINNED } from './release.ts';

const url = new URL('http://localhost:8103/healthcheck');
const options = { url, image: IMAGE };

function staging() {
  const entrypoint = ['node', 'server.js'];
  const cwd = '/usr/src/medplum';
  const server = {
    running: true, image: 'original', entrypoint, cwd, cmd: ['env'],
    storage: 'MEDPLUM_BINARY_STORAGE=file:./binary/',
    mounts: [{ Type: 'volume', Destination: cwd + '/binary', RW: true }],
  };
  const node = {
    id: server.image, entrypoint, cwd, os: 'linux', arch: 'arm64',
    digests: ['medplum/medplum-server@' + PINNED.MEDPLUM_IMAGE.split('@')[1]],
  };
  const bun = {
    entrypoint: ['bun', '--aot-program-file', './medbun.aot'], cwd, os: 'linux', arch: 'arm64',
    labels: {
      'org.opencontainers.image.base.name': PINNED.MEDPLUM_IMAGE,
      'org.opencontainers.image.revision': PINNED.MEDPLUM_COMMIT,
      'io.medbun.bun': PINNED.BUN_IMAGE,
      'io.medbun.revision': PINNED.MEDBUN_REVISION,
    },
  };
  const health = { version: MEDPLUM_VERSION + '-' + PINNED.MEDPLUM_COMMIT.slice(0, 7), ok: true, postgres: true, redis: true };
  const io = {
    docker(...args: string[]) {
      if (args[0] === 'ps') return 'staging';
      const target = args.at(-1);
      if (args[0] === 'container' && args[1] === 'inspect' && target === 'staging') return JSON.stringify(server);
      if (args[0] === 'image' && args[1] === 'inspect' && target === 'original') return JSON.stringify(node);
      if (args[0] === 'image' && args[1] === 'inspect' && target === IMAGE) return JSON.stringify(bun);
      throw new Error('Unexpected Docker command');
    },
    health: async () => health,
    storage: async () => 'file:./binary/',
  };
  return { server, node, bun, health, io };
}

test('a matched server passes staging preflight with manual checks remaining', async () => {
  const { io } = staging();
  const report = await doctor(options, io);
  expect(report.passed).toBeTrue();
  expect(report.checks.some(c => c.status === 'warn')).toBeTrue();
});

test('doctor requires one running Compose server or an explicit container', async () => {
  const { io, server } = staging();
  const ambiguous = { ...io, docker: (...args: string[]) => args[0] === 'ps' ? 'other\nstaging' : io.docker(...args) };
  expect((await doctor(options, ambiguous)).passed).toBeFalse();
  expect((await doctor({ ...options, container: 'staging' }, ambiguous)).passed).toBeTrue();
  server.running = false;
  expect((await doctor(options, io)).passed).toBeFalse();
});

test('a wrong health revision, unhealthy services, or a different rollback image block the switch', async () => {
  for (const change of [
    { version: MEDPLUM_VERSION + '-wrongrev' }, { postgres: false }, { redis: false }, { ok: false },
  ]) {
    const { io, health } = staging();
    Object.assign(health, change);
    expect((await doctor(options, io)).passed).toBeFalse();
  }
  const { io, node } = staging();
  node.digests = [];
  expect((await doctor(options, io)).passed).toBeFalse();
  const other = staging();
  other.node.id = 'different-image-id';
  expect((await doctor(options, other.io)).passed).toBeFalse();
});

test('incompatible platforms, labels, commands and custom entry points block migration', async () => {
  for (const change of [
    { os: 'windows' }, { arch: 'amd64' }, { cwd: '/different' }, { entrypoint: ['node'] }, { entrypoint: ['bun', 'other.js'] }, { labels: {} },
  ]) {
    const { io, bun } = staging();
    Object.assign(bun, change);
    expect((await doctor(options, io)).passed).toBeFalse();
  }
  for (const change of [{ entrypoint: ['node', '--trace-warnings'] }, { cmd: ['node', 'env'] }, { cmd: null }]) {
    const { io, server } = staging();
    Object.assign(server, change);
    expect((await doctor(options, io)).passed).toBeFalse();
  }
});

test('the effective mount must persist the configured directory and allow writes', async () => {
  const { io, server } = staging();
  const root = server.cwd + '/binary';
  server.storage = 'MEDPLUM_BINARY_STORAGE=file:' + root + '-other';
  expect((await doctor(options, io)).passed).toBeFalse();
  server.storage = 'MEDPLUM_BINARY_STORAGE=file:' + root + '/files';
  expect((await doctor(options, io)).passed).toBeTrue();
  server.mounts.push({ Type: 'bind', Destination: root + '/files', RW: false });
  expect((await doctor(options, io)).passed).toBeFalse();
  server.mounts[1] = { Type: 'tmpfs', Destination: root + '/files', RW: true };
  expect((await doctor(options, io)).passed).toBeFalse();
  server.storage = '';
  expect((await doctor(options, io)).passed).toBeFalse();
});

test('file mode requires a mounted configuration and uses the supplied JSON instead of environment settings', async () => {
  const { io, server } = staging();
  const config = { ...options, config: 'local.json' };
  server.cmd = ['file:/etc/server.json'];
  expect((await doctor(config, io)).passed).toBeFalse();
  server.mounts.push({ Type: 'bind', Destination: '/etc/server.json', RW: false });
  expect((await doctor(options, io)).passed).toBeFalse();
  expect((await doctor(config, io)).passed).toBeTrue();
  io.storage = async () => 'file:/unmounted';
  expect((await doctor(config, io)).passed).toBeFalse();
});

test('doctor reports no raw health, storage, or Docker details on failure', async () => {
  const { server, health, io } = staging();
  health.version = 'private-value';
  server.storage = 'MEDPLUM_BINARY_STORAGE=s3:private-value';
  const report = await doctor({ ...options, image: 'unavailable' }, io);
  expect(report.passed).toBeFalse();
  expect(JSON.stringify(report)).not.toContain('private-value');
  expect(JSON.stringify(report)).not.toContain('Unexpected Docker command');
});

test('unavailable health endpoint fails without printing its error', async () => {
  const { io } = staging();
  io.health = async () => { throw new Error('private-value'); };
  const report = await doctor(options, io);
  expect(report.passed).toBeFalse();
  expect(JSON.stringify(report)).not.toContain('private-value');
});

test('CLI returns a JSON report and status 1 when a container is missing', () => {
  const result = Bun.spawnSync([process.execPath, 'medbun.ts', 'doctor', '--container', crypto.randomUUID(), '--json']);
  expect(result.exitCode).toBe(1);
  const report = JSON.parse(result.stdout.toString());
  expect(report.passed).toBeFalse();
  expect(report.checks[0].status).toBe('fail');
});

test('CLI rejects credentials and prints usage without exposing the URL', () => {
  const result = Bun.spawnSync([process.execPath, 'medbun.ts', 'doctor', '--url', 'http://user:private-value@localhost']);
  expect(result.exitCode).toBe(2);
  expect(result.stderr.toString()).toContain('Usage');
  expect(result.stderr.toString()).not.toContain('private-value');
});
