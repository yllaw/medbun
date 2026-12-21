import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, readlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, posix, resolve } from 'node:path';
import { containerFormat, imageFormat, mountAt, type Check, type Container, type Image } from './docker.ts';
import { lookupImage, verifyImage } from './published.ts';
import { BUN_VERSION, checkServerVersion, MEDPLUM_VERSION, NODE_IMAGE, PINNED } from './release.ts';
import probeScript from './runtime-probe.cjs' with { type: 'text' };

type Command = 'doctor' | 'switch' | 'verify' | 'rollback' | 'status';
type Runtime = 'node' | 'bun';
type Options = {
  project?: string; file?: string[]; service?: string; envFile?: string[]; port?: string; dryRun?: boolean; yes?: boolean;
};
type Service = {
  scale?: number; deploy?: { replicas?: number }; stop_grace_period?: string;
  image?: string; command?: string[]; entrypoint?: string[]; healthcheck?: { test?: string[]; disable?: boolean };
  volumes?: { type: string; source?: string; target: string }[];
};
type Project = {
  name: string; services: Record<string, Service>; volumes?: Record<string, { name: string }>; networks?: unknown;
};
type Probe = {
  uid: number; port: number; config: string; runtimeVersion: string; version?: string; ok?: boolean;
  postgres?: boolean; redis?: boolean; capability?: boolean; storage?: string; accessible?: boolean; files?: boolean;
};
type SwitchState = {
  original: string; reference: string; imageId: string; revision: string; base: string; storage: string;
  port: number; arch: string; selected: Runtime;
};
type Report = {
  passed: boolean; checks: Check[]; project?: string; service?: string; runtime?: Runtime;
  image?: string; architecture?: string; runtimeVersion?: string; medplum?: string; revision?: string;
  reference?: string; rollback: boolean; storage?: string; postgres?: boolean; redis?: boolean;
  server?: boolean; capability?: boolean; restarts?: number; override?: string;
};

const official = NODE_IMAGE.replace(/:[^@]+@/, '@');
const system = {
  lookup: lookupImage,
  timeout: 180_000,
  docker(args: string[], input?: string) {
    const result = Bun.spawnSync(['docker', ...args], {
      stdin: input ? Buffer.from(input) : 'ignore', stdout: 'pipe', stderr: 'pipe',
      timeout: args.includes('up') ? 180_000 : 15_000,
      env: { ...Bun.env, COMPOSE_REMOVE_ORPHANS: '0' },
    });
    if (!result.success) throw new Error('Docker command failed');
    return result.stdout.toString().trim();
  },
};

class Blocked extends Error {}
function requireCheck(value: unknown, message: string): asserts value {
  if (!value) throw new Blocked(message);
}

export function composeFiles(files?: string[]) {
  if (files?.length) return files.map(file => resolve(file));
  if (Bun.env.COMPOSE_FILE) return Bun.env.COMPOSE_FILE.split(Bun.env.COMPOSE_PATH_SEPARATOR || delimiter).map(f => resolve(f));
  const names = ['compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml'];
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    const base = names.map(name => join(dir, name)).find(existsSync);
    if (base) {
      const extra = names.map(name => join(dir, name.replace('.', '.override.'))).find(existsSync);
      return extra ? [base, extra] : [base];
    }
    if (dir === dirname(dir)) return [];
  }
}

function override(service: string, runtime: Runtime, state: SwitchState) {
  const test = ['CMD', 'bun', '-e',
    `fetch("http://127.0.0.1:${state.port}/healthcheck").then(async r=>{const h=await r.json();` +
    'process.exit(r.ok&&h.ok&&h.postgres&&h.redis?0:1)}).catch(()=>process.exit(1))'];
  return JSON.stringify({ services: { [service]: runtime === 'node' ? { image: official, pull_policy: 'never' } : {
    image: state.reference, pull_policy: 'never', healthcheck: { test, interval: '5s', timeout: '5s', retries: 12, start_period: '60s' },
  } } }, null, 2) + '\n';
}

function atomic(path: string, data: string) {
  const temp = path + '.' + crypto.randomUUID();
  writeFileSync(temp, data, { flag: 'wx', mode: 0o600 });
  renameSync(temp, path);
}

function lock(directory: string) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, 'lock');
  try {
    symlinkSync(String(process.pid), path);
  } catch {
    const pid = Number(readlinkSync(path));
    requireCheck(Number.isSafeInteger(pid) && pid > 0, 'Inspect the invalid migration lock.');
    try {
      process.kill(pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
        rmSync(path);
        symlinkSync(String(process.pid), path);
        return path;
      }
    }
    throw new Blocked('Another migration is running. Wait for it to finish.');
  }
  return path;
}

function fingerprint(value: unknown) {
  return Bun.CryptoHasher.hash('sha256', JSON.stringify(value), 'hex');
}

function configDigest(service: Service, source: string) {
  if (source === 'env') return;
  const path = posix.resolve('/usr/src/medplum', source.slice(5));
  const mount = service.volumes?.filter(v => v.target === path || path.startsWith(v.target + '/'))
    .sort((a, b) => b.target.length - a.target.length)[0];
  requireCheck(mount?.type === 'bind' && mount.source, 'Bind mount the JSON configuration so it can be verified during recovery.');
  const file = join(mount.source, posix.relative(mount.target, path));
  return Bun.CryptoHasher.hash('sha256', readFileSync(file), 'hex');
}

function mountIdentities(project: Project, service: Service, io: typeof system) {
  return service.volumes?.map(mount => {
    if (mount.type === 'tmpfs') return mount.target;
    requireCheck(mount.source, 'Replace anonymous mounts with persistent named volumes or bind mounts before switching.');
    if (mount.type === 'bind') {
      const { dev, ino } = statSync(mount.source);
      return [mount.source, dev, ino];
    }
    const name = project.volumes?.[mount.source]?.name;
    requireCheck(mount.type === 'volume' && name, 'Confirm the declared server volume exists.');
    return [name, io.docker(['volume', 'inspect', '--format', '{{.CreatedAt}}', '--', name])];
  });
}

function storageCheck(project: Project, service: Service, server: Container, probe: Probe, report: Report) {
  const path = probe.storage;
  requireCheck(probe.uid === 1000, 'Run the server as UID 1000.');
  requireCheck(path, 'Set an explicit persistent Binary store.');
  if (path === 'external') {
    if (report.storage !== path) {
      report.checks.push({ status: 'warn', message: 'Confirm external Binary store access, persistence and backups in staging.' });
    }
    report.storage = path;
  } else {
    const mount = mountAt(server, path);
    const declared = service.volumes?.find(v => v.target === mount?.Destination);
    requireCheck(mount && declared?.source && (mount.Type === 'bind' && declared.type === 'bind' && mount.Source === declared.source ||
      mount.Type === 'volume' && declared.type === 'volume' && project.volumes?.[declared.source]?.name === mount.Name),
    probe.files ? 'Copy container-local Binary files to persistent storage and verify the copy before replacement.' :
      'Mount the Binary directory on the same named volume or bind mount before switching.');
    requireCheck(mount.RW && probe.accessible, 'Check Binary directory permissions for UID 1000 and use a writable mount without symlinks.');
    report.storage = mount.Type;
  }
  const mounts = server.mounts.map(m => [m.Type, m.Name, m.Source, m.Destination, m.RW]).sort();
  return fingerprint([probe.config, path, mounts]);
}

function identify(server: Container, node: Image, state?: SwitchState): Runtime {
  const runtime = server.image === node.id ? 'node' : state && server.image === state.imageId ? 'bun' : undefined;
  requireCheck(runtime, 'Unknown running image. Restore the exact official image or the recorded Medbun digest.');
  requireCheck(server.path === runtime && server.user === '1000' && server.cwd === node.cwd &&
    Bun.deepEquals(server.entrypoint, runtime === 'node' ? node.entrypoint : ['bun', '--aot-program-file', './medbun.aot']),
  'Remove custom entry points, working directories or user overrides. Use the image defaults.');
  return runtime;
}

function composeProject(options: Options, io: typeof system) {
  const files = composeFiles(options.file);
  requireCheck(files.length, 'Run in the Compose directory or select the original files with -f.');
  const args = ['compose', ...files.flatMap(f => ['-f', f]), ...(options.envFile ?? []).flatMap(f => ['--env-file', f])];
  if (options.project) args.push('-p', options.project);
  const project: Project = JSON.parse(io.docker([...args, 'config', '--format', 'json']));
  const candidates = Object.keys(project.services).filter(key => key === 'medplum-server' ||
    /^(docker\.io\/)?medplum\/medplum-server[:@]/.test(project.services[key].image ?? ''));
  const name = options.service ?? (candidates.length === 1 ? candidates[0] : '');
  requireCheck(/^[a-z0-9][a-z0-9_-]*$/.test(project.name) && /^[\w][\w.-]*$/.test(name) && Object.hasOwn(project.services, name),
    'Select one Medplum server with --service NAME and the correct -p and -f options.');
  const service = project.services[name];
  requireCheck((service.scale ?? 1) === 1 && (service.deploy?.replicas ?? 1) === 1, 'Select a single-replica Compose service.');
  const source = service.command?.[0];
  requireCheck(!service.entrypoint && service.command?.length === 1 && source &&
    (source === 'env' || /^file:[^,]+$/.test(source)), 'Remove custom entry points and Node flags. Use only env or one file: argument.');
  if (service.healthcheck?.disable || service.healthcheck?.test?.[0] === 'NONE') {
    throw new Blocked('Remove the disabled health check so the Bun probe can run.');
  }
  const relative = join('.medbun', project.name, name);
  const directory = join(dirname(files[0]), relative);
  const hash = (overlay?: string) => io.docker([...args, ...(overlay ? ['-f', '-'] : []), 'config', '--hash', name], overlay)
    .split('\n').find(line => line.startsWith(name + ' '))?.split(' ')[1];
  const originalHash = hash();
  requireCheck(originalHash, 'Use a Docker Compose version with config --hash support.');
  const container = (): { id: string; server: Container } | undefined => {
    const id = io.docker([...args, 'ps', '--all', '--quiet', name]);
    requireCheck(!id.includes('\n'), 'Select a project with only one server replica.');
    if (!id) return;
    const server: Container = JSON.parse(io.docker(['container', 'inspect', '--format', containerFormat, '--', id]));
    return { id, server };
  };
  return { args, project, name, service, source, relative, directory, hash, originalHash, container };
}

type Stack = ReturnType<typeof composeProject>;
type LiveServer = ReturnType<Stack['container']>;

function observe(stack: Stack, current: LiveServer, recovering: boolean, state: SwitchState | undefined,
  context: { report: Report; io: typeof system; node: Image; config?: string; port?: string }) {
  const { service, source, project, name, originalHash, hash } = stack;
  const { report, io, node, config, port } = context;
  if (!current) {
    requireCheck(recovering, 'Start one server in the selected project or roll back an interrupted switch.');
    return;
  }
  const { id, server } = current;
  const runtime = identify(server, node, state);
  report.runtime = runtime;
  report.image = runtime === 'node' ? official : state?.reference;
  const expected = runtime === 'node' && server.hash === originalHash ? originalHash : state && hash(override(name, runtime, state));
  requireCheck(expected && server.hash === expected,
    'Compose configuration differs from the running service. Restore the original files and environment.');
  report.restarts = server.restarts;
  requireCheck(Bun.deepEquals(server.cmd, service.command), 'Restore the original Medplum configuration arguments.');
  if (source.startsWith('file:')) {
    const mount = mountAt(server, posix.resolve(server.cwd, source.slice(5)));
    requireCheck(mount && ['bind', 'volume'].includes(mount.Type), 'Mount the JSON configuration outside the server container.');
  }
  if (recovering && !server.running) return;
  requireCheck(server.running, 'Start the selected server and retry.');
  let probe: Probe;
  try {
    probe = JSON.parse(io.docker(['exec', id, runtime, '-e', probeScript, source, port ?? '']));
  } catch {
    if (recovering && runtime === 'bun') return;
    throw new Blocked('Check the runtime, mounted JSON file and internal HTTP port.');
  }
  requireCheck(!config || config === probe.config, 'The mounted JSON differs from its bind source. Restore the original file.');
  const storage = storageCheck(project, service, server, probe, report);
  requireCheck(!state || state.storage === storage && state.port === probe.port,
    'Storage mounts, port or configuration changed. Restore the recorded configuration.');
  requireCheck(probe.version || recovering, 'Check GET /healthcheck and the internal HTTP port.');
  if (probe.version) {
    try {
      checkServerVersion(probe.version ?? '');
    } catch {
      throw new Blocked('Release or Git revision mismatch. Keep the original Medplum version and use matching CLI pins.');
    }
    report.medplum = MEDPLUM_VERSION;
    report.revision = PINNED.MEDPLUM_COMMIT;
  }
  report.server = probe.ok === true;
  report.postgres = probe.postgres === true;
  report.redis = probe.redis === true;
  report.capability = probe.capability === true;
  requireCheck(/^\d+\.\d+\.\d+$/.test(probe.runtimeVersion) && (runtime !== 'bun' || probe.runtimeVersion === BUN_VERSION),
    'Unexpected runtime version. Check the selected image.');
  report.runtimeVersion = probe.runtimeVersion;
  if (!recovering) {
    requireCheck(report.server && report.postgres && report.redis && (!server.health || server.health === 'healthy'),
      'Restore server, PostgreSQL, Redis and container health. Check the internal HTTP port.');
    requireCheck(report.capability, 'Check GET /fhir/R4/metadata for a CapabilityStatement.');
    requireCheck(server.restarts === 0, 'Investigate unexpected container restarts before continuing.');
  }
  return { storage, port: probe.port };
}

export async function migrate(command: Command, options: Options, io = system): Promise<Report> {
  const report: Report = { passed: false, checks: [], rollback: false };
  const target = command === 'switch' ? 'bun' : command === 'rollback' ? 'node' : undefined;
  let lockPath: string | undefined;
  let failure = 'Check Docker Compose access, file names, project and environment settings.';
  try {
    const stack = composeProject(options, io);
    const { args, project, name, service, source, relative, directory, hash, originalHash, container } = stack;
    report.project = project.name;
    report.service = name;
    const record = join(directory, 'state.json');
    const managed = join(directory, 'compose.json');
    if (target && !options.dryRun && options.yes) lockPath = lock(directory);
    failure = 'Check all server bind paths and named volumes. Restore missing storage before replacement.';
    const mounts = mountIdentities(project, service, io);
    const config = configDigest(service, source);
    const base = fingerprint([project.name, name, originalHash, mounts, project.networks, config]);
    failure = 'Restore the original .medbun rollback record and use the matching CLI build.';
    let state: SwitchState | undefined;
    if (existsSync(record)) {
      state = JSON.parse(readFileSync(record, 'utf8'));
      requireCheck(state && state.base === base, 'Restore the recorded Compose files, configuration and original storage.');
      requireCheck(state.original === official && state.revision === PINNED.MEDPLUM_COMMIT &&
        /^ghcr\.io\/yllaw\/medbun@sha256:[0-9a-f]{64}$/.test(state.reference) && Number.isInteger(state.port) && state.port > 0 && state.port < 65536 &&
        typeof state.imageId === 'string' && /^[a-f0-9]{64}$/.test(state.storage) &&
        (state.selected === 'node' || state.selected === 'bun'), failure);
      report.override = join(relative, 'compose.json');
    }
    requireCheck(command !== 'rollback' || state, 'No recorded switch for this project and service. Restore the original .medbun directory.');
    failure = 'Keep the exact official image locally for rollback. Pull ' + official + '.';
    const inspect = (image: string): Image => JSON.parse(io.docker(['image', 'inspect', '--format', imageFormat, '--', image]));
    const node = inspect(official);
    requireCheck(node.digests?.includes(official) && node.entrypoint?.[0] === 'node' && node.user === '1000' &&
      node.os === 'linux' && ['amd64', 'arm64'].includes(node.arch) && (!state || node.arch === state.arch), failure);
    report.rollback = !!state;
    report.reference = state?.reference;
    report.architecture = node.arch;
    failure = 'Check the selected project and server with docker compose ps.';
    const current = container();
    const context = { report, io, node, config, port: options.port };
    const recovering = command === 'rollback' && (!current?.server.running || current.server.image !== node.id);
    const observed = observe(stack, current, recovering, state, context);
    failure = 'No matching published digest. Check network access and install the CLI with the matching release pins.';
    const reference = state?.reference ?? await io.lookup();
    report.reference = reference;
    let bunId = state?.imageId;
    if (command !== 'rollback') {
      failure = 'Pull the exact compatible image with docker pull ' + reference + ' and verify its OCI labels.';
      const bun = inspect(reference);
      verifyImage(bun, reference);
      requireCheck(bun.os === node.os && bun.arch === node.arch && bun.user === node.user && bun.cwd === node.cwd &&
        Bun.deepEquals(bun.entrypoint, ['bun', '--aot-program-file', './medbun.aot']) && (!state || bun.id === bunId), failure);
      bunId = bun.id;
    }
    requireCheck(bunId, 'Restore the recorded Medbun image identity.');
    if (!target && state) {
      requireCheck(existsSync(managed) && readFileSync(managed, 'utf8') === override(name, state.selected, state),
        'The managed override changed. Inspect .medbun and repeat the intended switch or rollback.');
    }
    if (!target && state && state.selected !== report.runtime) {
      const message = 'The saved selection differs from the running server. Repeat switch or rollback.';
      if (command === 'verify') throw new Blocked(message);
      report.checks.push({ status: 'warn', message });
    }
    if (target !== 'node' && report.runtime === 'node' && service.healthcheck?.test?.some(arg => /\bnode\b/.test(arg))) {
      report.checks.push({ status: 'warn', message: 'The Node health check will be replaced by a Bun CMD probe during the switch.' });
    }
    if (target) {
      requireCheck(options.yes || options.dryRun, 'Drain traffic and jobs, then confirm with --yes or preview with --dry-run.');
      if (!state) {
        requireCheck(observed && report.runtime === 'node', 'Run doctor on the original Node server.');
        state = { original: official, reference, imageId: bunId, revision: PINNED.MEDPLUM_COMMIT,
          base, ...observed, arch: node.arch, selected: 'node' };
      }
      const selection = override(name, target, state);
      report.override = join(relative, 'compose.json');
      requireCheck(hash(selection), 'Check the generated Compose override against the base configuration.');
      if (options.dryRun) {
        report.checks.push({ status: 'pass', message: 'Would select ' + (target === 'bun' ? reference : official) + ' for ' + name + ' only.' });
      } else {
        failure = 'Could not save the rollback record and override. Check .medbun permissions.';
        const fresh = container();
        requireCheck(current?.id === fresh?.id && current?.server.image === fresh?.server.image &&
          hash() === originalHash && configDigest(service, source) === config &&
          Bun.deepEquals(mountIdentities(project, service, io), mounts),
          'The service or storage changed during preflight. Run doctor again.');
        state.selected = target;
        atomic(record, JSON.stringify(state, null, 2) + '\n');
        atomic(managed, selection);
        report.rollback = true;
        if (report.runtime !== target || !current?.server.running) {
          failure = 'Replacement failed. Keep traffic drained and run medbun rollback --yes with the same Compose options.';
          const timeout = service.stop_grace_period ? [] : ['--timeout', '60'];
          io.docker([...args, '-f', managed, 'up', '-d', '--no-deps', '--no-build', '--pull', 'never', ...timeout, name]);
          const until = Date.now() + io.timeout;
          while (true) {
            try {
              observe(stack, container(), false, state, context);
              requireCheck(report.runtime === target, failure);
              break;
            } catch (error) {
              if (Date.now() >= until) throw error;
              await Bun.sleep(1500);
            }
          }
        }
      }
    }
    if (!options.dryRun) report.checks.push({ status: 'pass', message: 'Verified runtime, release, dependencies, FHIR metadata and Binary configuration.' });
    report.passed = true;
  } catch (error) {
    report.checks.push({ status: 'fail', message: error instanceof Blocked ? error.message : failure });
  } finally {
    if (lockPath) rmSync(lockPath, { force: true });
  }
  return report;
}
