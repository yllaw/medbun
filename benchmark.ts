import assert from 'node:assert/strict';
import { chmodSync, mkdirSync } from 'node:fs';
import { trial } from './experiment.ts';
import { ARTIFACTS, prepare } from './prototype.ts';
import { publishedImage, registry, repository } from './published.ts';
import { checkLabels, IMAGE, imageTag, MEDBUN_REVISION, MEDPLUM_VERSION, NODE_IMAGE, run } from './release.ts';
import { kinds, summarize, summaryJSON } from './summarize.ts';
import { readTrial } from './tools/benchmark-data.ts';

const oha = '1.17.0';
const checksums = {
  amd64: '85c6eb98066b8c8bd513b2dd96fafd8f9863249ea653606bae1ca2e3a75c43d2',
  arm64: '0b360c858f6277a5fca691d38adbd2dbc8c344d049ddf1a12fee8a762351ea24',
};
const previousRevision = String(Number(MEDBUN_REVISION) - 1);
const previousTag = imageTag(MEDPLUM_VERSION, previousRevision);
const digest = /^ghcr\.io\/yllaw\/medbun@sha256:[a-f0-9]{64}$/;

async function install() {
  prepare();
  const arch = run(['docker', 'version', '--format', '{{.Server.Arch}}']);
  assert.ok(arch === 'amd64' || arch === 'arm64', 'Expected a native AMD64 or ARM64 Docker engine');
  const file = ARTIFACTS + '/oha';
  run(['curl', '-fsSL', '--retry', '3', 'https://github.com/hatoo/oha/releases/download/v' + oha + '/oha-linux-' + arch,
    '-o', file], 120_000);
  assert.equal(Bun.CryptoHasher.hash('sha256', await Bun.file(file).arrayBuffer(), 'hex'), checksums[arch]);
  chmodSync(file, 0o755);
}

export async function previousImage(request: (url: string, options: RequestInit) => Promise<Response> = fetch) {
  if (MEDBUN_REVISION === '1') return;
  const token = Bun.env.GH_TOKEN;
  const response = await request('https://api.github.com/repos/' + repository + '/releases/tags/' + previousTag,
    { signal: AbortSignal.timeout(15_000), headers: token ? {authorization: 'Bearer ' + token} : {} });
  if (response.status === 404) return;
  if (!response.ok) throw new Error('Cannot look up ' + previousTag + ' (HTTP ' + response.status + ')');
  return publishedImage(await response.json(), previousRevision);
}

type Images = {node: string; bun: string; previous?: string};
type Target = keyof Images;
type Config = {oha: string; images: Images; smoke: boolean};

export function schedule({images, smoke}: Config) {
  const targets: Target[] = images.previous ? ['node', 'previous', 'bun'] : ['node', 'bun'];
  const trials = [];
  for (let pair = 1; pair <= (smoke ? 1 : 5); pair++) {
    const order = pair % 2 ? targets : targets.toReversed();
    for (const target of order) {
      const image = images[target]!;
      const label = 'run' + pair + '-' + target;
      trials.push({pair, label, target, options: {image, position: trials.length + 1, smoke}});
    }
  }
  return trials;
}

function verifyImage(image: string, revision: string) {
  const [info] = JSON.parse(run(['docker', 'image', 'inspect', image]));
  assert.equal(info.Os, 'linux');
  assert.equal(info.Architecture, Bun.env.ARCH ?? run(['docker', 'version', '--format', '{{.Server.Arch}}']));
  checkLabels(info.Config.Labels, revision);
}

type Result = {target: Target; data: Awaited<ReturnType<typeof readTrial>>};

export function pairedChange(baseline: number[], current: number[]) {
  assert.ok(baseline.length === current.length && baseline.length > 0);
  const changes = baseline.map((value, i) => (current[i] / value - 1) * 100).sort((a, b) => a - b);
  assert.ok(changes.every(Number.isFinite));
  const mid = Math.floor(changes.length / 2);
  const median = (changes[mid] + changes[changes.length - 1 - mid]) / 2;
  return median.toFixed(1) + '% [' + changes[0].toFixed(1) + '%, ' + changes.at(-1)!.toFixed(1) + '%]';
}

function report(config: Config, results: Result[]) {
  const lines = [
    '## Same-host comparisons', '',
    'oha ' + config.oha + ' with 16 connections and identity encoding. Server limit of 0.5 CPU and 2 GiB.',
    'One FHIR probe precedes each batch. Every timed request must return HTTP 200.',
    'Changes are medians of paired percentages with observed ranges. Lower p95 is better.', '',
    'Candidate `' + config.images.bun + '`', '',
    'Node.js `' + config.images.node + '`', '',
    config.images.previous ? 'Previous Medbun `' + config.images.previous + '`' : 'No previous revision for these pins.', '',
    '| Candidate vs | Workload | Throughput change | p95 change |',
    '| --- | --- | ---: | ---: |',
  ];
  for (const target of ['node', 'previous'] as const) {
    if (!config.images[target]) continue;
    for (const [i, kind] of kinds.entries()) {
      const changes = (metric: 'successRps' | 'p95Ms') => {
        const values = (t: Target) => results.filter(r => r.target === t).map(r => r.data.workloads[i][metric]);
        return pairedChange(values(target), values('bun'));
      };
      lines.push(`| ${target === 'node' ? 'Node.js' : 'Previous Medbun'} | ${kind} | ${changes('successRps')} | ${changes('p95Ms')} |`);
    }
  }
  return lines.join('\n') + '\n';
}

async function compare(config: Config, directory: string, check: boolean) {
  const { images, smoke } = config;
  assert.equal(config.oha, oha);
  assert.equal(typeof smoke, 'boolean');
  assert.match(images.node, /^medplum\/medplum-server:\d+\.\d+\.\d+@sha256:[a-f0-9]{64}$/);
  if (smoke) assert.equal(images.bun, IMAGE);
  else assert.match(images.bun, digest);
  if (images.previous) {
    assert.match(images.previous, digest);
    assert.notEqual(images.previous, images.bun);
  }
  if (!check) {
    verifyImage(images.bun, MEDBUN_REVISION);
    if (images.previous) verifyImage(images.previous, previousRevision);
    mkdirSync(directory);
    await Bun.write(directory + '/plan.json', JSON.stringify(config, null, 2) + '\n');
  }
  const results: Result[] = [];
  for (const {label, target, options} of schedule(config)) {
    const runtime = target === 'node' ? 'node' : 'bun';
    if (!check) await trial(runtime, label, 'measure', options);
    const data = await readTrial(check ? directory : ARTIFACTS, label, runtime, check, options);
    if (!check) await Bun.write(directory + '/' + label + '-resources.json', JSON.stringify(data, null, 2) + '\n');
    results.push({target, data});
  }
  assert.equal(new Set(results.map(r => r.data.readiness.health.version)).size, 1);
  assert.equal(new Set(results.map(r => r.data.readiness.engine)).size, 2);
  const summary = summarize(results.filter(r => r.target !== 'previous').map(({data}) => ({
    runtime: data.readiness.runtime, workloads: data.workloads,
  })));
  for (const [name, content] of [['summary.json', summaryJSON(summary)], ['paired.md', report(config, results)]]) {
    const path = directory + '/' + name;
    if (check) assert.ok(await Bun.file(path).text() === content, 'Regenerate ' + name);
    else await Bun.write(path, content);
  }
}

if (import.meta.main) {
  const [command, directory] = Bun.argv.slice(2);
  if (command === 'install') await install();
  else if (command === 'previous') console.log(await previousImage() ?? '');
  else if (command === '--check' && directory) await compare(await Bun.file(directory + '/plan.json').json(), directory, true);
  else if ((command === 'measure' || command === 'smoke') && directory) {
    const smoke = command === 'smoke';
    const bun = smoke ? IMAGE : registry + '@' + Bun.env.DIGEST;
    const images = { node: NODE_IMAGE, bun, previous: Bun.env.PREVIOUS || undefined };
    await compare({oha, images, smoke}, directory, false);
  } else throw new Error('Use install, previous, measure DIR, smoke DIR or --check DIR');
}
