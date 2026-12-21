import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Check } from './docker.ts';
import { lookupImage } from './published.ts';
import { MEDPLUM_VERSION, NODE_IMAGE } from './release.ts';
import compose from './compose.yaml' with { type: 'text' };
import rollback from './compose.rollback.yaml' with { type: 'text' };
import config from './server-config.json' with { type: 'text' };
import probe from './rollback-probe.ts' with { type: 'text' };
import api from './api.ts' with { type: 'text' };
import binary from './binary.ts' with { type: 'text' };
import fixture from './fixture.ts' with { type: 'text' };
import metrics from './metrics.ts' with { type: 'text' };

const server = 'medplum-server';
const app = 'medplum-app';

export function syntheticProject() {
  const project = 'medbun-verify-' + crypto.randomUUID();
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'medbun-verify-')));
  const storage = join(directory, 'binary');
  const env: NodeJS.ProcessEnv = { ...Bun.env, ROLLBACK_STORAGE: storage, ROLLBACK_NODE_IMAGE: NODE_IMAGE };
  for (const name of Object.keys(env)) {
    if (/^(COMPOSE|MEDBUN|MEDPLUM)_/.test(name)) delete env[name];
  }
  const overlay = {
    services: {
      [app]: { image: 'medplum/medplum-app:' + MEDPLUM_VERSION, networks: ['isolated'] },
      [server]: {
        depends_on: { postgres: { condition: 'service_healthy' }, redis: { condition: 'service_started' } },
        healthcheck: {
          test: ['CMD', 'node', '-e', 'fetch("http://127.0.0.1:8103/healthcheck").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))'],
          interval: '2s', timeout: '6s', start_period: '120s', retries: 5,
        },
      },
    },
  };
  const files = {
    'compose.yaml': compose, 'compose.rollback.yaml': rollback, 'compose.synthetic.yaml': JSON.stringify(overlay),
    'server-config.json': config, 'probe/rollback-probe.ts': probe, 'probe/api.ts': api,
    'probe/binary.ts': binary, 'probe/fixture.ts': fixture, 'probe/metrics.ts': metrics,
  };
  try {
    mkdirSync(storage);
    chmodSync(storage, 0o777);
    mkdirSync(join(directory, 'probe'));
    for (const [name, contents] of Object.entries(files)) writeFileSync(join(directory, name), contents);
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
  const flags = ['-p', project, '-f', 'compose.yaml', '-f', 'compose.rollback.yaml', '-f', 'compose.synthetic.yaml'];
  return { directory, project, flags, env };
}

declare const MEDBUN_BUILD_PINS: string;

export async function synthetic() {
  const checks: Check[] = [];
  const { directory, project, flags, env } = syntheticProject();
  const executable = typeof MEDBUN_BUILD_PINS === 'string' ? [process.execPath] : [process.execPath, Bun.main];
  const pass = (message: string) => checks.push({ status: 'pass', message });

  function run(...cmd: string[]) {
    const result = Bun.spawnSync(cmd, { cwd: directory, env, timeout: 300_000, stdout: 'pipe', stderr: 'pipe' });
    if (!result.success) throw new Error('Synthetic command failed');
    return result.stdout.toString().trim();
  }

  const stack = (...args: string[]) => run('docker', 'compose', ...flags, ...args);
  const cli = (command: string, ...args: string[]) =>
    run(...executable, command, ...flags, '--service', server, '--json', ...args);
  const serverId = () => stack('ps', '-q', server);

  function peers() {
    const ids = stack('ps', '-q', 'postgres', 'redis', app).split('\n').sort();
    if (ids.length !== 3) throw new Error('Missing dependency');
    return run('docker', 'inspect', '--format', '{{.Id}} {{.State.StartedAt}}', ...ids);
  }

  let stage = 'release lookup';
  let started = false;
  try {
    const image = await lookupImage();

    function exercise(phase: 'baseline' | 'switch' | 'restart' | 'rollback') {
      const files = join(directory, 'probe');
      const result = run('docker', 'run', '--rm', '--network', project + '-isolated',
        '--mount', `type=bind,src=${files},dst=/artifacts,readonly`,
        '--entrypoint', 'bun', image, '/artifacts/rollback-probe.ts', phase);
      if (phase === 'baseline' || phase === 'switch') writeFileSync(join(files, phase + '.json'), result);
      else if (JSON.parse(result).passed !== true) throw new Error('Persistence check failed');
    }

    stage = 'isolated Compose startup';
    started = true;
    stack('up', '-d', '--wait', '--wait-timeout', '180');
    const original = peers();
    const node = serverId();

    function change(command: 'switch' | 'rollback', expected: string) {
      stage = command;
      cli(command, '--yes');
      const id = serverId();
      const actual = run('docker', 'inspect', '--format', '{{.Image}}', id);
      if (actual !== run('docker', 'image', 'inspect', '--format', '{{.Id}}', expected)) throw new Error('Wrong image');
      cli(command, '--yes');
      if (id !== serverId() || peers() !== original) throw new Error('Unexpected container replacement');
      cli('status');
      cli('verify');
      return id;
    }

    stage = 'official server probe';
    exercise('baseline');
    pass('Authenticated, stored and read a synthetic Patient and Binary, and executed a Bot on Node.');
    stage = 'preflight';
    cli('doctor');
    cli('switch', '--dry-run');
    if (serverId() !== node || peers() !== original) throw new Error('Dry run changed containers');

    const bun = change('switch', image);
    stage = 'Bun probe';
    exercise('switch');
    pass('Verified the original data and Bot on Bun, validated and updated an Observation, uploaded a Binary and received a Subscription.');

    stage = 'restart';
    run('docker', 'restart', '--timeout', '60', bun);
    const deadline = Date.now() + 180_000;
    while (run('docker', 'inspect', '--format', '{{.State.Health.Status}}', bun) !== 'healthy') {
      if (Date.now() >= deadline) throw new Error('Restart timed out');
      await Bun.sleep(1000);
    }
    cli('verify');
    exercise('restart');
    pass('Searched and read the saved resources, checked both Binary files and executed the Bot after restart.');

    change('rollback', NODE_IMAGE);
    stage = 'rollback probe';
    exercise('rollback');
    pass('Verified both sets of data and the Bot on the original Node image. PostgreSQL, Redis and the app kept their containers and start times.');
  } catch {
    checks.push({ status: 'fail', message: `Synthetic verification failed during ${stage}. Check Docker, image access and available resources.` });
  } finally {
    try {
      if (started) stack('down', '--volumes', '--timeout', '60');
      rmSync(directory, { recursive: true, force: true });
    } catch {
      checks.push({ status: 'fail', message: `Check Docker cleanup for disposable project ${project}.` });
    }
  }
  return { passed: checks.every(check => check.status === 'pass'), checks };
}
