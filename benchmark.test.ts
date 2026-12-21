import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pairedChange, previousImage, schedule } from './benchmark.ts';
import { ohaMeasurement } from './oha.ts';
import { registry } from './published.ts';
import { imageTag, MEDBUN_REVISION, MEDPLUM_VERSION, NODE_IMAGE, PINNED } from './release.ts';
import { readTrial } from './tools/benchmark-data.ts';

const images = {node: NODE_IMAGE, bun: registry + '@sha256:' + 'c'.repeat(64), previous: registry + '@sha256:' + 'b'.repeat(64)};
const config = {oha: '1.17.0', images, smoke: false};

test('each round compares the same images and reverses who runs first', () => {
  for (const previous of [undefined, images.previous]) {
    const trials = schedule({...config, images: {...images, previous}});
    const order = previous ? [images.node, previous, images.bun] : [images.node, images.bun];
    for (let pair = 1; pair <= 5; pair++) {
      const group = trials.filter(t => t.pair === pair);
      expect(group.map(t => t.options.image)).toEqual(pair % 2 ? order : order.toReversed());
    }
    expect(trials.length).toBe(order.length * 5);
    expect(new Set(trials.map(t => t.label)).size).toBe(trials.length);
  }
  expect(schedule({...config, smoke: true})).toHaveLength(3);
});

test('paired changes compare each round before taking the median', () => {
  expect(pairedChange([100, 200, 300, 400, 500], [200, 220, 150, 480, 600])).toBe('20.0% [-50.0%, 100.0%]');
  expect(() => pairedChange([1], [1, 2])).toThrow();
  expect(() => pairedChange([0], [1])).toThrow();
});

test('a missing prior release permits Node-only comparison, a lookup failure or conflicting pins do not', async () => {
  let requested = false;
  expect(await previousImage(async () => {
    requested = true;
    return new Response(null, {status: 404});
  })).toBeUndefined();
  if (MEDBUN_REVISION === '1') {
    expect(requested).toBeFalse();
    return;
  }
  await expect(previousImage(async () => new Response(null, {status: 503}))).rejects.toThrow('503');
  const revision = String(Number(MEDBUN_REVISION) - 1);
  const tag = imageTag(MEDPLUM_VERSION, revision);
  const args = Object.entries({...PINNED, MEDBUN_REVISION: revision}).map(([k,v]) => 'ARG ' + k + '=' + v);
  const body = ['`' + images.previous + '`', ...args].join('\n');
  const release = {draft: false, prerelease: false, tag_name: tag, body};
  expect(await previousImage(async url => {
    expect(url.endsWith('/releases/tags/' + tag)).toBeTrue();
    return Response.json(release);
  })).toBe(images.previous);
  const conflict = body.replace(PINNED.MEDPLUM_COMMIT, '0'.repeat(40));
  await expect(previousImage(async () => Response.json({...release, body: conflict}))).rejects.toThrow('pins');
});

test('replay binds HTTP results to the recorded image, order, warmup and measured latency', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'medbun-oha-'));
  try {
    const label = 'run1-bun';
    const file = label + '-resources.json';
    const path = join(dir, file);
    const data = await Bun.file(join(import.meta.dir, 'benchmarks/2026-12-20-r1/arm64', file)).json();
    const options = {image: images.bun, position: 3, smoke: true};
    data.oha = options;
    const batch = (count: number) => ({
      statusCodeDistribution: {'200': count}, errorDistribution: {},
      summary: {total: 1, requestsPerSec: count, successRate: 1},
      latencyPercentiles: {p50: 0.01, p95: 0.02, p99: 0.03},
    });
    for (const row of data.workloads) Object.assign(row, ohaMeasurement(row.kind, 64, batch(64)), {warmup: batch(16)});
    await Bun.write(path, JSON.stringify(data));
    const replay = () => readTrial(dir, label, 'bun', true, options);
    expect(await replay()).toEqual(data);
    for (const change of [{image: images.previous}, {position: 1}, {smoke: false}]) {
      await expect(readTrial(dir, label, 'bun', true, {...options, ...change})).rejects.toThrow();
    }
    data.workloads[0].p95Ms = 22;
    await Bun.write(path, JSON.stringify(data));
    await expect(replay()).rejects.toThrow('Mismatched oha');
    data.workloads[0].p95Ms = 20;
    data.workloads[0].warmup = batch(15);
    await Bun.write(path, JSON.stringify(data));
    await expect(replay()).rejects.toThrow('HTTP 200');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
