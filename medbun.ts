import { containerFormat, imageFormat, mountAt, type Check, type Container, type Image } from './docker.ts';
import { parseArgs } from 'node:util';
import { checkLabels, checkServerVersion, IMAGE, MEDBUN_REVISION, NODE_IMAGE } from './release.ts';
import { lookupImage, tag, verifyImage } from './published.ts';
import { composeFiles, migrate } from './migration.ts';
import { synthetic } from './synthetic.ts';

const help = `Usage: medbun doctor | status | verify [Compose options] [--json]
       medbun switch | rollback [Compose options] (--dry-run | --yes) [--json]
       medbun verify --synthetic --disposable [--json]
       medbun release [--json]
       medbun verify --image REFERENCE [--json]
       medbun doctor [--container NAME_OR_ID] [--url BASE_URL] [--image REFERENCE] [--config PATH]
       medbun --version

Run from the original Compose directory. Pull the digest from medbun release first.
  -f, --file PATH          Original Compose file, repeat in merge order
  -p, --project NAME       Compose project name (also --project-name)
  --env-file PATH          Compose environment file, repeat in merge order
  --service NAME           Single server service, detected from the image by default
  --port NUMBER            Internal HTTP port, detected from env or mounted JSON
  --dry-run                Preview without writing or replacing containers
  --yes                    Confirm server-only replacement after draining jobs and traffic
  --json                   Print a machine-readable report

Doctor, status and ordinary verify are read-only. Synthetic verification creates
and removes a separate disposable project. Never point it at an existing stack.`;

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

type Result = { passed: boolean; checks: Check[] };

function print(report: Result, json?: boolean) {
  if (json) console.log(JSON.stringify(report));
  else {
    if ('project' in report) {
      const r = report as Awaited<ReturnType<typeof migrate>>;
      console.log(`${r.project}/${r.service}  ${r.runtime ?? 'unknown'} ${r.runtimeVersion ?? ''}  linux/${r.architecture ?? '?'}`);
      if (r.medplum) console.log(`Medplum ${r.medplum}  ${r.revision}`);
      if (r.image) console.log(r.image);
      if (r.reference && r.reference !== r.image) console.log('Candidate ' + r.reference);
      const health = (value?: boolean) => value === undefined ? '?' : value ? 'ok' : 'failed';
      console.log(`Server ${health(r.server)}  PostgreSQL ${health(r.postgres)}  Redis ${health(r.redis)}  FHIR ${health(r.capability)}`);
      console.log(`Binary ${r.storage ?? '?'}  Restarts ${r.restarts ?? '?'}  Rollback ${r.rollback ? 'available' : 'not recorded'}`);
      if (r.override) console.log('Compose override ' + r.override);
    }
    const labels = { pass: 'PASS', warn: 'WARNING', fail: 'BLOCKED' };
    for (const { status, message } of report.checks) console.log(`[${labels[status]}] ${message}`);
  }
  process.exitCode = report.passed ? 0 : 1;
}

if (import.meta.main) {
  try {
    const [command, ...args] = Bun.argv.slice(2);
    const { values: v } = parseArgs({ args, options: {
      container: { type: 'string' }, url: { type: 'string' }, image: { type: 'string' }, config: { type: 'string' },
      file: { type: 'string', short: 'f', multiple: true }, project: { type: 'string', short: 'p' },
      'project-name': { type: 'string' }, 'env-file': { type: 'string', multiple: true },
      service: { type: 'string' }, port: { type: 'string' }, 'dry-run': { type: 'boolean' }, yes: { type: 'boolean' },
      synthetic: { type: 'boolean' }, disposable: { type: 'boolean' },
      json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } });
    const targeting = v.file || v.project || v['project-name'] || v['env-file'] || v.service || v.port;
    const legacy = v.container || v.config || v.url;
    const write = v.yes || v['dry-run'];
    if (Object.values(v).flat().includes('') || v.project && v['project-name'] ||
        v.port && (!/^\d+$/.test(v.port) || Number(v.port) < 1 || Number(v.port) > 65535) ||
        write && (v.yes && v['dry-run'] || command !== 'switch' && command !== 'rollback')) throw new Error();
    if (command === '--help' || command === '-h' || v.help) {
      console.log(help);
    } else if (command === '--version' && args.length === 0) {
      console.log(tag);
    } else if (v.synthetic || v.disposable) {
      if (command !== 'verify' || !v.synthetic || !v.disposable || targeting || legacy || v.image) throw new Error();
      print(await synthetic(), v.json);
    } else if (command === 'release' || command === 'verify' && (v.image || !targeting && !composeFiles().length)) {
      if (targeting || legacy || command === 'release' && v.image) throw new Error();
      try {
        const reference = await lookupImage();
        if (command === 'verify') {
          const image = v.image ?? Bun.env.MEDBUN_IMAGE ?? reference;
          verifyImage(JSON.parse(system.docker('image', 'inspect', '--format', imageFormat, '--', image)), reference);
        }
        const report = command === 'verify' ? { reference, verified: true } : { reference };
        console.log(v.json ? JSON.stringify(report) : reference);
      } catch {
        const error = 'Check the published release, local image digest and labels for ' + tag + '.';
        if (v.json) console.log(JSON.stringify({ error, verified: false }));
        else console.error(error);
        process.exitCode = 1;
      }
    } else if (command === 'doctor' && (legacy || v.image || !targeting && !composeFiles().length)) {
      const url = new URL(v.url ?? 'http://localhost:8103');
      if (targeting || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error();
      url.pathname = url.pathname.replace(/(\/healthcheck)?\/?$/, '/healthcheck');
      print(await doctor({ ...v, url, image: v.image ?? Bun.env.MEDBUN_IMAGE ?? IMAGE }), v.json);
    } else {
      if (legacy || v.image || !['switch', 'rollback', 'verify', 'doctor', 'status'].includes(command)) throw new Error();
      print(await migrate(command as Parameters<typeof migrate>[0], {
        project: v.project ?? v['project-name'], service: v.service, file: v.file, envFile: v['env-file'],
        port: v.port, dryRun: v['dry-run'], yes: v.yes,
      }), v.json);
    }
  } catch {
    console.error(help);
    process.exitCode = 2;
  }
}
