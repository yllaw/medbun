import assert from 'node:assert/strict';
import { kinds, summarize, type Measurement, type Rows } from '../summarize.ts';
import { chart, tables } from './benchmark-charts.ts';

export const reviewed = `${import.meta.dir}/../benchmarks/2026-12-19-bundled`;
type Variant = 'node' | 'jit' | 'aot';
type Trial = {
  id: string; round: number; order: Variant[]; variant: Variant; cleanExit: boolean; version: string;
  workloads: (Measurement & {concurrency: number; persisted?: number})[];
};

export async function bundled(arch: 'amd64' | 'arm64') {
  const base = `${reviewed}/${arch}`;
  const host = await Bun.file(base + '/host.txt').text();
  assert.ok(host.startsWith('2565e5f59002377199f99311a35d86156912fb42 50457276456 ' + arch + ' '));
  const lines = await Bun.file(base + '/trials.jsonl').text();
  const trials: Trial[] = lines.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(trials.length, 18);
  const orders = new Set<string>();
  const images = new Map<Variant, string>();
  for (let i = 0; i < trials.length; i += 3) {
    const block = trials.slice(i, i + 3);
    const order = block.map(t => t.variant);
    assert.deepEqual(order.toSorted(), ['aot', 'jit', 'node']);
    orders.add(order.join(','));
    for (const t of block) {
      assert.deepEqual(t.order, order);
      assert.equal(t.round, i / 3 + 1);
      assert.ok(t.cleanExit && t.version === '5.3.1-87a80a0');
      assert.ok(host.includes(arch + ' ' + t.id + ' '));
      if (images.has(t.variant)) assert.equal(images.get(t.variant), t.id);
      images.set(t.variant, t.id);
      assert.deepEqual(t.workloads.map(w => w.kind), [...kinds]);
      for (const w of t.workloads) {
        assert.equal(w.concurrency, 16);
        assert.equal(w.requests, {patient: 5000, search: 1500, transaction: 500, bot: 500}[w.kind]);
        assert.ok(w.requests === w.successes && w.failures === 0);
        assert.ok(Math.abs(w.successRps - 1000 * w.requests / w.elapsedMs) < 1e-6);
        if (w.kind === 'transaction') assert.equal(w.persisted, w.requests * 3);
      }
    }
  }
  assert.equal(orders.size, 6);
  assert.equal(new Set(images.values()).size, 3);
  function rows(candidate: Variant) {
    const selected = trials.filter(t => t.variant === 'node' || t.variant === candidate);
    const report = summarize(selected.map(t => ({ runtime: t.variant === 'node' ? 'node' : 'bun', workloads: t.workloads })));
    assert.equal(report.requests, 90000);
    return report.workloads as Rows;
  }
  return { aot: rows('aot'), jit: rows('jit') };
}

if (import.meta.main) {
  for (const arch of ['amd64', 'arm64'] as const) {
    const { aot } = await bundled(arch);
    const svg = chart(aot, '5.3.1', { bun: 'Bun 1.5 AOT', node: 'Node.js 24.22.1' });
    for (const [name, text] of [['comparison.svg', svg], ['results.md', tables(aot)]]) {
      const path = `${reviewed}/${arch}/${name}`;
      if (Bun.argv.includes('--check')) assert.ok(await Bun.file(path).text() === text, 'Stale ' + path);
      else await Bun.write(path, text);
    }
  }
}
