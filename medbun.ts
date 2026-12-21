import { posix } from 'node:path';
import { parseArgs } from 'node:util';
import { checkLabels, checkServerVersion, IMAGE, MEDBUN_REVISION, NODE_IMAGE } from './release.ts';
import { lookupImage, tag, verifyImage } from './published.ts';

const help = `Usage: medbun doctor [options]
       medbun release [--json]
       medbun verify [--image REFERENCE] [--json]

Use --version to print the pinned Medbun tag.
The release command prints the published digest for this build. The verify
command also checks the local Docker image and its labels against the release.

Doctor checks a running Node server before a staging switch. It reads Docker
metadata and GETs /healthcheck. No command pulls or replaces images.

  --container NAME_OR_ID   Default: one running Compose medplum-server
  --url BASE_URL           Default: http://localhost:8103
  --image REFERENCE        Local candidate. Defaults to MEDBUN_IMAGE or ${IMAGE}
  --config PATH            Local copy of the JSON mounted for a file: argument
  --json                   Print a machine-readable report`;

type Check = { status: 'pass' | 'warn' | 'fail'; message: string };
type Container = {
  running: boolean; image: string; entrypoint: string[]; cmd: string[] | null; cwd: string;
  storage?: string; mounts: { Type: string; Destination: string; RW: boolean }[];
};
type Image = {
  id: string; digests: string[]; os: string; arch: string; entrypoint: string[]; cwd: string;
  labels: Record<string, string>;
};

const containerFormat = `{"running":{{json .State.Running}},"image":{{json .Image}},
"entrypoint":{{json .Config.Entrypoint}},"cmd":{{json .Config.Cmd}},"cwd":{{json .Config.WorkingDir}},
"mounts":{{json .Mounts}}{{range .Config.Env}}{{if eq (index (split . "=") 0) "MEDPLUM_BINARY_STORAGE"}},"storage":{{json .}}{{end}}{{end}}}`;
const imageFormat = `{"id":{{json .Id}},"digests":{{json .RepoDigests}},"os":{{json .Os}},"arch":{{json .Architecture}},
"entrypoint":{{json .Config.Entrypoint}},"cwd":{{json .Config.WorkingDir}},"labels":{{json .Config.Labels}}}`;

const system = {
  docker(...args: string[]) {
    const result = Bun.spawnSync(['docker', ...args], { timeout: 10000, stdout: 'pipe', stderr: 'pipe' });
    if (!result.success) throw new Error('Docker inspection failed');
    return result.stdout.toString().trim();
  },
  async health(url: URL) {
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error('Health request failed');
    return response.json() as Promise<{ version: string; ok: boolean; postgres: boolean; redis: boolean }>;
  },
  async storage(file: string): Promise<unknown> {
    return (await Bun.file(file).json()).binaryStorage;
  },
};

function mountAt(server: Container, path: string) {
  const target = posix.resolve(server.cwd, path);
  return server.mounts.filter(({ Destination }) => target === Destination || target.startsWith(Destination + '/'))
    .sort((a, b) => b.Destination.length - a.Destination.length)[0];
}

async function configuration(server: Container, file: string | undefined, io: typeof system): Promise<Check> {
  const source = server.cmd?.length === 1 ? server.cmd[0] : '';
  let storage: unknown;
  if (source === 'env' && !file) {
    storage = server.storage?.slice('MEDPLUM_BINARY_STORAGE='.length);
  } else if (source.startsWith('file:') && source.length > 5 && !source.includes(',')) {
    const mount = mountAt(server, source.slice(5));
    if (!mount || !['bind', 'volume'].includes(mount.Type)) {
      return { status: 'fail', message: 'Mount the server configuration outside the container before replacement.' };
    }
    if (!file) return { status: 'fail', message: 'Supply the mounted JSON file with --config PATH.' };
    try {
      storage = await io.storage(file);
    } catch {
      return { status: 'fail', message: 'Check that --config points to a readable JSON configuration file.' };
    }
  } else {
    return { status: 'fail', message: 'Use the env argument alone or a single file: argument with --config.' };
  }
  if (typeof storage === 'string' && /^(s3|gs|azure):.+/.test(storage)) {
    return { status: 'warn', message: 'Verify access and persistence with the external binary store in staging.' };
  }
  if (typeof storage !== 'string' || !storage.startsWith('file:') || storage.length === 5) {
    return { status: 'fail', message: 'Check the binary storage configuration. No supported store was found.' };
  }
  const mount = mountAt(server, storage.slice(5));
  if (!mount?.RW || !['bind', 'volume'].includes(mount.Type)) {
    return { status: 'fail', message: 'Move existing binaries to a writable bind mount or volume before switching.' };
  }
  return { status: 'pass', message: 'The configuration points to a writable binary storage mount.' };
}

type Options = { container?: string; url: URL; image: string; config?: string };

export async function doctor(options: Options, io = system) {
  const checks: Check[] = [];
  function check(passed: boolean, success: string, failure: string) {
    checks.push(passed ? { status: 'pass', message: success } : { status: 'fail', message: failure });
  }
  function blocked(message: string) {
    checks.push({ status: 'fail', message });
    return { passed: false, checks };
  }

  let server: Container;
  try {
    let id = options.container;
    if (!id) {
      const ids = io.docker('ps', '--filter', 'label=com.docker.compose.service=medplum-server', '--quiet', '--no-trunc').split('\n');
      if (ids.length !== 1 || !ids[0]) return blocked('Select one running staging server with --container NAME_OR_ID.');
      id = ids[0];
    }
    server = JSON.parse(io.docker('container', 'inspect', '--format', containerFormat, '--', id));
    if (server.running !== true) return blocked('Select a running Node server with --container.');
  } catch {
    return blocked('Check Docker access and the staging container name.');
  }

  const health = await io.health(options.url).catch(() => undefined);
  if (health) {
    check(health.ok === true && health.postgres === true && health.redis === true,
      'The server, PostgreSQL and Redis are healthy.', 'Restore server, PostgreSQL and Redis health.');
    try {
      checkServerVersion(health.version);
      checks.push({ status: 'pass', message: `The running release matches Medplum ${health.version}.` });
    } catch {
      checks.push({ status: 'fail', message: 'Match the Medplum release and source revision in /healthcheck to the Dockerfile.' });
    }
  } else {
    checks.push({ status: 'fail', message: 'Check --url and confirm the server responds to GET /healthcheck.' });
  }

  let node: Image;
  try {
    node = JSON.parse(io.docker('image', 'inspect', '--format', imageFormat, '--', server.image));
    const digest = NODE_IMAGE.replace(/:[^@]+@/, '@');
    check(node.id === server.image && node.digests?.includes(digest),
      `The rollback image is available locally. Pin ${digest}.`, 'Keep the exact official image locally and match its digest to the Dockerfile.');
    check(node.entrypoint?.[0] === 'node' && Bun.deepEquals(node.entrypoint, server.entrypoint),
      'The server uses the official Node entry point.', 'Remove custom entry points before the staging switch.');
    checks.push(await configuration(server, options.config, io));
  } catch {
    return blocked('Check that Docker can inspect the running server and its original local image.');
  }

  let bun: Image;
  try {
    bun = JSON.parse(io.docker('image', 'inspect', '--format', imageFormat, '--', options.image));
  } catch {
    return blocked('Check --image and pull or build the matching Medbun image locally.');
  }
  check(node.os === 'linux' && bun.os === 'linux' && node.arch === bun.arch && ['arm64', 'amd64'].includes(bun.arch),
    'Both images use the same supported Linux architecture.', 'Use matching Linux AMD64 or ARM64 images.');
  check(Bun.deepEquals(bun.entrypoint, ['bun', '--aot-program-file', './medbun.aot']) && bun.cwd === server.cwd,
    'The Bun entry point and working directory match the switch requirements.', 'Check the candidate entry point and server working directory.');
  try {
    checkLabels(bun.labels);
    checks.push({ status: 'pass', message: `Candidate matches the pinned Medplum base, source, Bun and Medbun r${MEDBUN_REVISION}.` });
  } catch {
    return blocked(`Use a candidate built with this checkout's Medplum and Bun pins and Medbun revision r${MEDBUN_REVISION}.`);
  }
  if (options.config) checks.push({ status: 'warn', message: 'Confirm that the supplied JSON matches the mounted configuration.' });
  checks.push({ status: 'warn', message: 'Verify file access as UID 1000, restores, jobs, WebSockets and integrations during the staging rehearsal.' });
  return { passed: !checks.some(c => c.status === 'fail'), checks };
}

if (import.meta.main) {
  try {
    const [command, ...args] = Bun.argv.slice(2);
    const { values } = parseArgs({ args, options: {
      container: { type: 'string' }, url: { type: 'string' },
      image: { type: 'string' }, config: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } });
    if (command === '--help' || command === '-h' || values.help) {
      console.log(help);
    } else if (command === '--version' && args.length === 0) {
      console.log(tag);
    } else if (command === 'release' || command === 'verify') {
      if (values.container !== undefined || values.config !== undefined || values.url !== undefined ||
          (command === 'release' && values.image !== undefined) || values.image === '') throw new Error('Unexpected flag');
      try {
        const reference = await lookupImage();
        if (command === 'verify') {
          const image = values.image ?? Bun.env.MEDBUN_IMAGE ?? reference;
          verifyImage(JSON.parse(system.docker('image', 'inspect', '--format', imageFormat, '--', image)), reference);
        }
        const report = command === 'verify' ? { reference, verified: true } : { reference };
        console.log(values.json ? JSON.stringify(report) : reference);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Release verification failed';
        if (values.json) console.log(JSON.stringify({ error: message, verified: false }));
        else console.error(message);
        process.exitCode = 1;
      }
    } else {
      const url = new URL(values.url ?? 'http://localhost:8103');
      if (command !== 'doctor' || values.container === '' || values.image === '' || values.config === '' ||
          !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
        throw new Error('Invalid command or URL');
      }
      url.pathname = url.pathname.replace(/(\/healthcheck)?\/?$/, '/healthcheck');
      const report = await doctor({ ...values, url, image: values.image ?? Bun.env.MEDBUN_IMAGE ?? IMAGE });
      if (values.json) console.log(JSON.stringify(report));
      else {
        for (const { status, message } of report.checks) console.log(`[${status.toUpperCase()}] ${message}`);
        console.log(report.passed ? 'Preflight passed. Rehearse the switch in staging.' : 'Preflight failed. Resolve blockers before switching.');
      }
      process.exitCode = report.passed ? 0 : 1;
    }
  } catch {
    console.error(help);
    process.exitCode = 2;
  }
}
