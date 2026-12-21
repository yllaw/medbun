import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate } from './migration.ts';
import { registry } from './published.ts';
import { BUN_VERSION, MEDPLUM_VERSION, NODE_IMAGE, PINNED } from './release.ts';

const official = NODE_IMAGE.replace(/:[^@]+@/, '@');
const reference = registry + '@sha256:' + 'a'.repeat(64);
const folders: string[] = [];
afterEach(() => {
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function staging() {
  const directory = mkdtempSync(join(tmpdir(), 'medbun-test-'));
  folders.push(directory);
  const file = join(directory, 'custom.yaml');
  const options = { file: [file], project: 'clinic-test', yes: true };
  const service = { image: NODE_IMAGE, command: ['env'], environment: { SECRET: 'private-value' },
    volumes: [{ type: 'volume', source: 'files', target: '/binary' }],
    healthcheck: { test: ['CMD', 'node', '-e', 'private-value'] } };
  const config = { name: options.project, services: { api: service }, volumes: { files: { name: 'stable' } } };
  const cwd = '/usr/src/medplum';
  const common = { os: 'linux', arch: 'arm64', user: '1000', cwd };
  const node = { ...common, id: 'original', digests: [official], entrypoint: ['node', 'server.js'] };
  const bun = { ...common, id: 'candidate', digests: [reference],
    entrypoint: ['bun', '--aot-program-file', './medbun.aot'], labels: {
      'org.opencontainers.image.base.name': NODE_IMAGE, 'org.opencontainers.image.revision': PINNED.MEDPLUM_COMMIT,
      'io.medbun.bun': PINNED.BUN_IMAGE, 'io.medbun.revision': PINNED.MEDBUN_REVISION,
    } };
  const server = { image: node.id, running: true, restarts: 0, hash: 'base', entrypoint: node.entrypoint,
    cwd, cmd: service.command, user: '1000', path: 'node',
    mounts: [{ Type: 'volume', Name: 'stable', Destination: '/binary', RW: true }] };
  const probe = { version: MEDPLUM_VERSION + '-' + PINNED.MEDPLUM_COMMIT.slice(0, 7), ok: true,
    postgres: true, redis: true, capability: true, port: 9123, runtimeVersion: '24.22.1',
    storage: '/binary', accessible: true, files: true, uid: 1000 };
  const mutations: string[][] = [];
  const flags = { interrupt: false, drift: false, offline: false, missing: false, unhealthy: false, volumeMissing: false };
  const io = {
    async lookup() {
      if (flags.offline) throw new Error('private-value');
      return reference;
    },
    docker(args: string[], stdin?: string) {
      if (args[0] === 'compose') {
        if (args.includes('--hash')) {
          const overlay = stdin ? JSON.parse(stdin) : undefined;
          return 'api ' + (overlay ? overlay.services.api.image : flags.drift ? 'changed' : 'base');
        }
        if (args.includes('config')) return JSON.stringify(config);
        if (args.includes('ps')) return flags.missing ? '' : 'server';
        if (args.includes('up')) {
          mutations.push(args);
          if (flags.interrupt) throw new Error('private-value');
          const overlay = JSON.parse(stdin ?? readFileSync(args[args.lastIndexOf('-f') + 1], 'utf8'));
          const next = overlay.services.api;
          const image = next.image === reference ? bun : node;
          Object.assign(server, { hash: next.image, image: image.id, entrypoint: image.entrypoint,
            path: image.entrypoint[0], running: true, restarts: 0 });
          probe.runtimeVersion = image === bun ? BUN_VERSION : '24.22.1';
          probe.ok = !flags.unhealthy;
          flags.missing = false;
          return '';
        }
      }
      if (args[0] === 'volume' && !flags.volumeMissing) return '2026-01-01T00:00:00Z';
      if (args[0] === 'container') return JSON.stringify(server);
      if (args[0] === 'image') {
        const target = args.at(-1);
        if (target === official || target === node.id) return JSON.stringify(node);
        if (target === reference || target === bun.id) return JSON.stringify(bun);
      }
      if (args[0] === 'exec') return JSON.stringify(probe);
      throw new Error('private-value');
    },
    timeout: 0,
  };
  return { io, options, service, node, bun, server, probe, flags, mutations,
    folder: join(directory, '.medbun'), override: join(directory, '.medbun', options.project, 'api', 'compose.json') };
}

test('doctor and dry runs identify custom services without writing or leaking configuration', async () => {
  const { options, io, folder, mutations } = staging();
  for (const command of ['doctor', 'status', 'verify', 'switch'] as const) {
    const report = await migrate(command, { ...options, yes: false, dryRun: command === 'switch' }, io);
    expect(report.passed).toBeTrue();
    expect(report).toMatchObject({ runtime: 'node', revision: PINNED.MEDPLUM_COMMIT, service: 'api', reference });
    expect(JSON.stringify(report)).not.toContain('private-value');
  }
  expect((await migrate('switch', { ...options, yes: false }, io)).passed).toBeFalse();
  expect(existsSync(folder)).toBeFalse();
  expect(mutations).toBeEmpty();
});

test('unsafe candidates, configuration, dependencies and storage block before replacement', async () => {
  for (const breakStack of [
    (s: ReturnType<typeof staging>) => { s.bun.labels['org.opencontainers.image.revision'] = 'incorrect'; },
    s => { s.bun.digests = []; }, s => { s.bun.arch = 'amd64'; }, s => { s.node.digests = []; },
    s => { s.server.image = 'other'; }, s => { s.server.user = '0'; }, s => { s.server.restarts = 2; },
    s => { s.server.mounts = []; }, s => { s.server.mounts[0].RW = false; }, s => { s.server.mounts[0].Name = 'other'; },
    s => { s.service.command = ['node', 'index.js']; }, s => { s.flags.drift = true; },
    s => { s.probe.accessible = false; }, s => { s.probe.capability = false; }, s => { s.probe.postgres = false; },
    s => { s.probe.redis = false; }, s => { s.probe.version = MEDPLUM_VERSION + '-deadbee'; },
  ] as ((s: ReturnType<typeof staging>) => void)[]) {
    const s = staging();
    breakStack(s);
    const result = await migrate('switch', s.options, s.io);
    expect(result.passed).toBeFalse();
    expect(s.mutations).toBeEmpty();
    expect(JSON.stringify(result)).not.toContain('private-value');
    if (!s.server.mounts.length) expect(JSON.stringify(result)).toContain('container-local');
  }
});

test('switch and rollback converge without replacing neighbors, even offline', async () => {
  const { options, io, override, flags, mutations, server } = staging();
  for (const command of ['switch', 'rollback'] as const) {
    for (let i = 0; i < 2; i++) {
      const result = await migrate(command, options, io);
      expect(result.passed).toBeTrue();
      expect(result.runtime).toBe(command === 'switch' ? 'bun' : 'node');
      flags.offline = true;
    }
    const text = readFileSync(override, 'utf8');
    expect(text).not.toContain('private-value');
    const service = JSON.parse(text).services.api;
    if (command === 'switch') {
      expect(service.image).toBe(reference);
      expect(service.healthcheck.test.slice(0, 3)).toEqual(['CMD', 'bun', '-e']);
      expect(service.healthcheck.test[3]).toContain('9123');
    } else expect(service).toEqual({ image: official, pull_policy: 'never' });
  }
  expect(server.image).toBe('original');
  expect(mutations).toHaveLength(2);
  for (const args of mutations) {
    expect(args).toContain('--no-deps');
    expect(args).toContain('--no-build');
    expect(args.at(-1)).toBe('api');
  }
});

for (const command of ['switch', 'rollback'] as const) {
  test(`verify blocks the wrong runtime after an interrupted ${command}`, async () => {
    const { options, io, flags, mutations } = staging();
    if (command === 'rollback') expect((await migrate('switch', options, io)).passed).toBeTrue();

    flags.interrupt = true;
    expect((await migrate(command, options, io)).passed).toBeFalse();
    flags.interrupt = false;

    const attempts = mutations.length;
    const verify = () => migrate('verify', { file: options.file, project: options.project }, io);
    const result = await verify();
    expect(result.runtime).toBe(command === 'switch' ? 'node' : 'bun');
    expect(result.passed).toBeFalse();
    expect(result.checks.some(check => check.status === 'fail')).toBeTrue();
    expect(mutations).toHaveLength(attempts);

    expect((await migrate(command, options, io)).passed).toBeTrue();
    expect((await verify()).passed).toBeTrue();
  });
}

test('rollback recovers failed starts and a missing container after an interruption', async () => {
  for (const missing of [true, false]) {
    const { options, io, flags, server } = staging();
    flags.interrupt = missing;
    flags.unhealthy = !missing;
    expect((await migrate('switch', options, io)).passed).toBeFalse();
    Object.assign(flags, { interrupt: false, missing, unhealthy: false, offline: true });
    expect((await migrate('rollback', options, io)).passed).toBeTrue();
    expect(server.image).toBe('original');
  }
});

test('a changed revision, service configuration or rollback record stops rollback', async () => {
  for (const problem of ['version', 'drift', 'state']) {
    const { options, io, flags, mutations, probe, override } = staging();
    expect((await migrate('switch', options, io)).passed).toBeTrue();
    if (problem === 'version') probe.version = '9.9.9-abc1234';
    if (problem === 'drift') flags.drift = true;
    if (problem === 'state') writeFileSync(join(override, '../state.json'), '{}');
    expect((await migrate('rollback', options, io)).passed).toBeFalse();
    expect(mutations).toHaveLength(1);
  }
});

test('rollback refuses to recreate a missing volume after a failed replacement', async () => {
  const { io, options, flags, mutations } = staging();
  expect((await migrate('switch', options, io)).passed).toBeTrue();
  flags.volumeMissing = flags.missing = true;
  expect((await migrate('rollback', options, io)).passed).toBeFalse();
  expect(mutations).toHaveLength(1);
});

test('status still reports the running Node server if the release cannot be fetched', async () => {
  const { io, options, flags, mutations } = staging();
  flags.offline = true;
  const result = await migrate('status', options, io);
  expect(result.runtime).toBe('node');
  expect(result.revision).toBe(PINNED.MEDPLUM_COMMIT);
  expect(result.storage).toBe('volume');
  expect(mutations).toBeEmpty();
});

test('write probes require both explicit flags and refuse existing stack selectors', () => {
  for (const args of [
    ['verify', '--synthetic'], ['verify', '--disposable'], ['verify', '--synthetic', '--disposable', '-p', 'existing'],
    ['verify', '--synthetic', '--disposable', '--url', 'http://localhost:8103'],
    ['switch', '--container', 'example', '--yes'], ['switch', '--yes', '--dry-run'], ['doctor', '--port', '70000'],
  ]) {
    const result = Bun.spawnSync([process.execPath, 'medbun.ts', ...args]);
    expect(result.exitCode).toBe(2);
  }
});

test('reject scaled services, unavailable health endpoints and drifted selection records', async () => {
  const scaled = staging();
  Object.assign(scaled.service, { deploy: { replicas: 2 } });
  expect((await migrate('switch', scaled.options, scaled.io)).passed).toBeFalse();
  expect(scaled.mutations).toBeEmpty();
  const down = staging();
  Object.assign(down.probe, { version: undefined, ok: false });
  const report = await migrate('doctor', down.options, down.io);
  expect(report.passed).toBeFalse();
  expect(report.checks.at(-1)?.message).toContain('/healthcheck');
  const changed = staging();
  expect((await migrate('switch', changed.options, changed.io)).passed).toBeTrue();
  writeFileSync(changed.override, 'unrelated');
  expect((await migrate('status', changed.options, changed.io)).passed).toBeFalse();
  expect((await migrate('rollback', changed.options, changed.io)).passed).toBeTrue();
});

test('state and generated override contain no credentials or expanded configuration', async () => {
  const { io, options, override } = staging();
  expect((await migrate('switch', options, io)).passed).toBeTrue();
  for (const file of [override, join(override, '../state.json')]) {
    expect(readFileSync(file, 'utf8')).not.toMatch(/private-value|SECRET|environment/);
  }
});

test('a stopped Bun server cannot roll back against an edited mounted JSON file', async () => {
  const { options, io, server, service, probe, mutations } = staging();
  const file = options.file[0] + '.json';
  const config = JSON.stringify({ binaryStorage: 'file:/binary', port: probe.port });
  writeFileSync(file, config);
  service.command[0] = 'file:/config/server.json';
  service.volumes.push({ type: 'bind', source: file, target: '/config/server.json' });
  Object.assign(probe, { config: Bun.CryptoHasher.hash('sha256', config, 'hex') });
  server.mounts.push({ Type: 'bind', Name: '', Destination: '/config/server.json', RW: false });
  expect((await migrate('switch', options, io)).passed).toBeTrue();
  server.running = false;
  writeFileSync(file, JSON.stringify({ binaryStorage: 'file:/elsewhere' }));
  expect((await migrate('rollback', options, io)).passed).toBeFalse();
  expect(mutations).toHaveLength(1);
});
