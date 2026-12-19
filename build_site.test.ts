import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { buildSite } from './build_site.ts';
import type { Rows } from './summarize.ts';

const archs = ['amd64', 'arm64'] as const;
const data = `${import.meta.dir}/benchmarks/2026-12-19`;
const directory = mkdtempSync(`${tmpdir()}/medbun-site-`);
const output = `${directory}/public`;
let page: string;

beforeAll(async () => {
  await buildSite(output);
  page = await Bun.file(`${output}/index.html`).text();
});

afterAll(() => rmSync(directory, { recursive: true }));

test('build includes only the public assets and the exact migration prompt', async () => {
  expect(readdirSync(output).sort()).toEqual([
    'apple-touch-icon.png', 'controls.js', 'index.html', 'llm.txt', 'llms.txt', 'mark.svg', 'medbun-share.png', 'sitemap.xml', 'style.css',
  ]);
  expect(await Bun.file(`${output}/llms.txt`).text()).toContain('https://medbun.org/llm.txt');
  const prompt = await Bun.file(`${output}/llm.txt`).text();
  expect(prompt).toContain('Leave production unchanged.');
  const preview = page.match(/<pre id="migration-prompt">.*?<\/pre>/s)![0];
  expect(Bun.XML.parse(preview, { compact: false }).children).toEqual([prompt]);
  expect(page).toContain('data-copy="migration-prompt"');
  expect(page).toContain('src="controls.js"');
  expect(Bun.file(`${output}/controls.js`).size).toBeGreaterThan(0);
  expect(await Bun.file(`${output}/sitemap.xml`).text()).toContain('<loc>https://medbun.org/</loc>');
  expect(page).not.toMatch(/@@\w+@@/);
});

test('link previews and icons use the published HTTPS assets and correct dimensions', async () => {
  const root = 'https://medbun.org/';
  const og = new Map<string, string>();
  const names = new Map<string, string>();
  const links = new Map<string, string>();
  new HTMLRewriter()
    .on('head meta[property]', { element(el) { og.set(el.getAttribute('property')!, el.getAttribute('content')!); } })
    .on('head meta[name]', { element(el) { names.set(el.getAttribute('name')!, el.getAttribute('content')!); } })
    .on('head link', { element(el) { links.set(el.getAttribute('rel')!, el.getAttribute('href')!); } })
    .transform(page);
  expect(links.get('canonical')).toBe(root);
  expect(links.get('apple-touch-icon')).toBe(root + 'apple-touch-icon.png');
  expect(og.get('og:url')).toBe(root);
  expect(og.get('og:site_name')).toBe('Medbun');
  expect(og.get('og:type')).toBe('website');
  expect(og.get('og:description')).toStartWith('Medplum FHIR server on Bun. Swap one Docker image');
  expect(names.get('description')).toBe(og.get('og:description'));
  expect(og.get('og:image')).toBe(root + 'medbun-share.png');
  expect(og.get('og:image:type')).toBe('image/png');
  expect(names.get('twitter:card')).toBe('summary_large_image');
  for (const field of ['title', 'description', 'image', 'image:alt']) {
    const value = og.get('og:' + field);
    expect(value?.trim()).toBeTruthy();
    expect(names.get('twitter:' + field)).toBe(value);
  }
  const size = [Number(og.get('og:image:width')), Number(og.get('og:image:height'))];
  expect(size).toEqual([1200, 630]);
  for (const [asset, dimensions] of [['medbun-share.png', size], ['apple-touch-icon.png', [180, 180]]] as const) {
    const png = new DataView(await Bun.file(`${output}/${asset}`).arrayBuffer());
    expect(png.getBigUint64(0)).toBe(0x89504e470d0a1a0an);
    expect([png.getUint32(16), png.getUint32(20)]).toEqual([...dimensions]);
  }
});

test('cloud exports identify one run and image', async () => {
  const sources = [];
  for (const arch of archs) {
    const host = await Bun.file(`${data}/${arch}/host.txt`).text();
    expect(host).toContain(`Linux ${arch.toUpperCase()}, GitHub-hosted`);
    expect(host).toContain('Medbun image ghcr.io/yllaw/medbun@sha256:');
    expect(host).toContain('Benchmark run https://github.com/yllaw/medbun/actions/runs/');
    sources.push(host.split('\n').filter(line => /^(Medbun |Benchmark run )/.test(line)));
    const { requests, failures } = await Bun.file(`${data}/${arch}/summary.json`).json();
    expect([requests, failures]).toEqual([75000, 0]);
  }
  expect(sources[0]).toEqual(sources[1]);
});

function descendants(node: Bun.XML.Node, name: string): Bun.XML.Node[] {
  if (node.name === name) return [node];
  return node.children.flatMap(child => typeof child === 'object' && 'name' in child ? descendants(child, name) : []);
}

test('both architectures render all reviewed medians on shared scales', async () => {
  const sections = page.match(/<section id="\w+-metric-.*?<\/section>/gs)!;
  expect(sections).toHaveLength(8);
  const panels = sections.map(section => Bun.XML.parse(section, { compact: false }));
  const metrics = [['successRps', 1], ['serverCpuMsPerRequest', 2], ['serverWorkingSetMiB', 1], ['p95Ms', 1]] as const;
  const readme = await Bun.file(`${import.meta.dir}/README.md`).text();
  const samples = [];
  for (const arch of archs) {
    const { workloads }: { workloads: Rows } = await Bun.file(`${data}/${arch}/summary.json`).json();
    const rows = [workloads.patient, workloads.search, workloads.transaction, workloads.bot];
    samples.push({ arch, bars: rows.flatMap(row => [row.bun, row.node]) });
    expect(page).toContain(`name="arch" id="${arch}"`);
    expect(page).toContain(`/${arch}/results.md`);
    expect(readme).toContain(`https://medbun.org/?arch=${arch}#benchmarks`);
    const panel = panels.find(p => p.attributes.id === `${arch}-metric-0`)!;
    const labels = rows.map(row => {
      const b = row.bun.successRps, n = row.node.successRps;
      const overlap = Math.max(b.min, n.min) <= Math.min(b.max, n.max);
      return overlap ? 'Too close' : `${(b.median / n.median).toFixed(2)}× Node`;
    });
    expect(descendants(panel, 'strong').map(s => s.children[0])).toEqual(labels);
  }
  for (const [index, [key, decimals]] of metrics.entries()) {
    const maximum = Math.max(...samples.flatMap(({ bars }) => bars.map(s => s[key].max)));
    for (const { arch, bars } of samples) {
      const panel = panels.find(p => p.attributes.id === `${arch}-metric-${index}`)!;
      expect(panel.attributes.class).toBe(`panel ${arch}`);
      expect(panel.attributes['aria-label'].startsWith(arch.toUpperCase())).toBe(true);
      const medians = bars.map(s => s[key].median);
      expect(descendants(panel, 'b').map(b => b.children[0])).toEqual(medians.map(m => m.toFixed(decimals)));
      expect(descendants(panel, 'i').map(i => i.attributes.style)).toEqual(medians.map(m => `--width:${(m / maximum * 100).toFixed(2)}%`));
    }
  }
});

test('refuses to publish unrelated files', async () => {
  await Bun.write(`${directory}/private.txt`, 'private');
  await expect(buildSite(directory)).rejects.toThrow('empty or new');
  expect(await Bun.file(`${directory}/index.html`).exists()).toBe(false);
});
