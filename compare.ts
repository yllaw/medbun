import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, renameSync } from 'node:fs';
import { ARTIFACTS, IMAGES, SERVER, prepare } from './prototype.ts';
import { IMAGE, run } from './release.ts';
import { trial } from './experiment.ts';

const orders = [
  ['node', 'jit', 'aot'], ['aot', 'jit', 'node'],
  ['jit', 'aot', 'node'], ['node', 'aot', 'jit'],
  ['aot', 'node', 'jit'], ['jit', 'node', 'aot'],
] as const;

const phase = Bun.argv[2];
assert.ok(phase === 'measure' || phase === 'profiles' || phase === 'packages');
prepare();
mkdirSync(phase, {recursive: true});
const variants = ['control', 'core', 'pg', 'medplum', 'router', 'together', 'jit'];
const packageOrders = variants.map((_, i) => [0, 1, 6, 2, 5, 3, 4].map(n => variants[(n + i) % variants.length]));
const rounds = phase === 'packages' ? packageOrders : phase === 'measure' ? orders : orders.slice(0, 1);
for (const [i, order] of rounds.entries()) {
  for (const variant of order) {
    IMAGES.bun = variant === 'jit' ? 'medbun:matched-jit' : phase === 'packages' ? 'medbun:probe-' + variant : IMAGE;
    const engine = variant === 'node' ? 'node' : 'bun';
    const label: string = `${phase}-${i+1}-${variant}`;
    const image = IMAGES[engine];
    const id = run(['docker', 'image', 'inspect', '--format', '{{.Id}}', image]);
    const started = Date.now();
    await trial(engine, label, phase === 'profiles' ? 'writes' : phase);
    const exit: {ExitCode: number; OOMKilled: boolean} = await Bun.file(`${ARTIFACTS}/${label}-exit.json`).json();
    assert.ok(exit.ExitCode === 0 && exit.OOMKilled === false);
    const {readiness, workloads} = await Bun.file(`${ARTIFACTS}/${label}-resources.json`).json();
    assert.equal(workloads.length, phase === 'measure' ? 4 : 1);
    for (const row of workloads) {
      for (const side of [row.resources.before, row.resources.after]) {
        for (const key in side) {
          const {cpu_stats: {cpu_usage: {total_usage}, throttling_data}, memory_stats: {usage, stats: {inactive_file}}} = side[key];
          side[key] = {cpu_stats: {cpu_usage: {total_usage}, throttling_data}, memory_stats: {usage, stats: {inactive_file}}};
        }
        assert.ok(side[SERVER].cpu_stats.cpu_usage.total_usage > 0);
      }
      const {samples} = await Bun.file(`${ARTIFACTS}/${label}-${row.kind}.json`).json();
      assert.equal(samples.length, row.successes);
      assert.ok(samples.every((s: {ms:number,ok:boolean}) => s.ok && s.ms > 0));
      row.ms = samples.map((s: {ms:number}) => s.ms);
    }
    const record = {variant, id, engine, label, round: i+1, order, started, version: readiness.health.version,
      startupSeconds: readiness.startupSeconds, cleanExit: true, workloads};
    await Bun.write(`${phase}/${label}.json`, JSON.stringify(record));
    if (phase === 'profiles') {
      for (const file of readdirSync(ARTIFACTS).filter(f => f.endsWith('.cpuprofile'))) {
        renameSync(`${ARTIFACTS}/${file}`, `${phase}/${variant}-${file}`);
      }
    }
  }
}
