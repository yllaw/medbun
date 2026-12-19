import { afterEach, beforeEach, expect, test } from 'bun:test';
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

const data = `${import.meta.dir}/tools/benchmark-data.ts`;
const charts = `${import.meta.dir}/tools/benchmark-charts.ts`;
let directory: string;
let source: string;
let output: string;

beforeEach(() => {
  directory = mkdtempSync(`${tmpdir()}/medbun-benchmark-`);
  source = `${directory}/source`;
  output = `${directory}/output`;
  cpSync(`${import.meta.dir}/benchmarks/2026-10-28`, source, { recursive: true });
});
afterEach(() => rmSync(directory, { recursive: true }));

function run(...args: string[]) {
  const result = Bun.spawnSync([process.execPath, ...args]);
  if (!result.success) throw new Error(result.stderr.toString());
}

function labels(node: Bun.XML.Node): string[] {
  if (node.name === 'text') return node.children.map(String);
  return node.children.flatMap(child => typeof child === 'object' && 'name' in child ? labels(child) : []);
}

test('export excludes host data and replays the original summary byte for byte', async () => {
  const path = `${source}/run1-bun-resources.json`;
  const trial = JSON.parse((await Bun.file(path).text()).replaceAll('medbun-', 'local-project-'));
  trial.readiness.health.hostname = 'local-project-host';
  await Bun.write(path, JSON.stringify(trial));
  run(data, source, output);
  const files = readdirSync(output);
  expect(files).toHaveLength(11);
  for (const file of files) expect(await Bun.file(`${output}/${file}`).text()).not.toContain('local-project');
  const summary = `${output}/summary.json`;
  expect(await Bun.file(summary).text()).toBe(await Bun.file(`${source}/summary.json`).text());
  run(data, '--check', output);
  await Bun.write(summary, '{}');
  expect(() => run(data, '--check', output)).toThrow('Published summary differs');
  expect(await Bun.file(summary).text()).toBe('{}');
});

test('failed sample prevents export even when aggregates claim success', async () => {
  const path = `${source}/run1-node-patient.json`;
  const batch = await Bun.file(path).json();
  batch.samples[0].ok = false;
  await Bun.write(path, JSON.stringify(batch));
  expect(() => run(data, source, output)).toThrow('failed or missing samples');
  expect(existsSync(output)).toBe(false);
});

test('nonzero container exit prevents exporting a partial set', async () => {
  await Bun.write(`${source}/run5-bun-exit.json`, '{"ExitCode": 1, "OOMKilled": false}');
  expect(() => run(data, source, output)).toThrow('did not exit cleanly');
  expect(existsSync(output)).toBe(false);
});

test('rejects invalid counters and unexpected fields during offline replay', async () => {
  run(data, source, output);
  const path = `${output}/run1-bun-resources.json`;
  const trial = await Bun.file(path).json();
  trial.readiness.health.hostname = 'local-host';
  await Bun.write(path, JSON.stringify(trial));
  expect(() => run(data, '--check', output)).toThrow('unexpected data');
  delete trial.readiness.health.hostname;
  trial.workloads[0].resources.after['medbun-server'].cpu_stats.cpu_usage.total_usage = 0;
  await Bun.write(path, JSON.stringify(trial));
  expect(() => run(data, '--check', output)).toThrow('CPU counters');
});

test('chart reports measured versions and rejects stale labels', async () => {
  run(data, source, output);
  run(charts, output);
  const path = `${output}/comparison.svg`;
  const svg = await Bun.file(path).text();
  const text = labels(Bun.XML.parse(svg, { compact: false }));
  for (const label of ['Medbun · Bun 1.4.4', 'Official · Node 24.22.1', '439.6', '295.7', '1.49× Node']) {
    expect(text).toContain(label);
  }
  run(charts, output, '--check');
  await Bun.write(path, svg.replace('439.6', '123.4'));
  expect(() => run(charts, output, '--check')).toThrow('comparison.svg');
});

test('callouts compare unrounded medians and flag overlapping ranges', async () => {
  run(data, source, output);
  const path = `${output}/summary.json`;
  const summary = await Bun.file(path).json();
  const { bun, node } = summary.workloads.patient;
  bun.successRps = { min: 14, median: 14.96, max: 16 };
  node.successRps = { min: 9, median: 10.04, max: 11 };
  bun.serverCpuMsPerRequest = { min: 2.3, median: 2.4, max: 2.5 };
  node.serverCpuMsPerRequest = { min: 1.9, median: 2, max: 2.1 };
  bun.serverWorkingSetMiB = { min: 300, median: 320, max: 340 };
  node.serverWorkingSetMiB = { min: 380, median: 400, max: 420 };
  bun.p95Ms = { min: 90, median: 95, max: 100 };
  node.p95Ms = { min: 100, median: 105, max: 110 };
  await Bun.write(path, JSON.stringify(summary));
  run(charts, output);
  const svg = await Bun.file(`${output}/comparison.svg`).text();
  const text = labels(Bun.XML.parse(svg, { compact: false }));
  expect(text.flatMap((label, index) => label === 'Patient read' ? [text[index + 1]] : []))
    .toEqual(['1.49× Node', '20% higher', '20% lower', 'Too close']);
});
