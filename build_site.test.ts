import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { buildSite } from './build_site.ts';
import { IMAGE } from './release.ts';
import { kinds } from './summarize.ts';
import { readRows, tables } from './tools/benchmark-charts.ts';

const archs = ['amd64', 'arm64'] as const;
const release = 'benchmarks/2026-12-20-r1';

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
    'aot', 'apple-touch-icon.png', 'controls.js', 'docs', 'index.html', 'llm.txt', 'llms.txt', 'mark.svg', 'medbun-share.png', 'sitemap.xml', 'style.css',
  ]);
  expect(await Bun.file(`${output}/llms.txt`).text()).toContain('https://medbun.org/llm.txt');
  const prompt = await Bun.file(`${output}/llm.txt`).text();
  expect(prompt).toContain('Leave production unchanged.');
  const preview = page.match(/<pre id="migration-prompt">.*?<\/pre>/s)![0];
  expect(Bun.XML.parse(preview, { compact: false }).children).toEqual([prompt]);
  expect(page).toContain('data-copy="migration-prompt"');
  expect(page).toContain(`docker pull ghcr.io/yllaw/${IMAGE}</code>`);
  expect(page).toContain('src="controls.js"');
  expect(Bun.file(`${output}/controls.js`).size).toBeGreaterThan(0);
  expect(await Bun.file(`${output}/sitemap.xml`).text()).toContain('<loc>https://medbun.org/</loc>');
  expect(page).not.toMatch(/@@\w+@@/);
});

test('the docs page renders the migration guide with working navigation and copyable commands', async () => {
  const docs = await Bun.file(`${output}/docs/index.html`).text();
  expect(page).toContain('href="/docs/"');
  expect(docs).toContain('rel="canonical" href="https://medbun.org/docs/"');
  expect(await Bun.file(`${output}/sitemap.xml`).text()).toContain('<loc>https://medbun.org/docs/</loc>');
  for (const command of ['doctor', 'switch --dry-run', 'switch --yes', 'verify --synthetic --disposable', 'status', 'rollback --yes']) {
    expect(docs).toContain('medbun ' + command);
  }
  expect(docs).toContain('data-copy="command-1"');
  expect(docs).toContain('https://github.com/yllaw/medbun/blob/main/examples/compose.medbun.yaml');
  expect(docs).not.toMatch(/@@\w+@@|href="(?!https:|#|\/)/);
  for (const [, id] of docs.matchAll(/href="#([^"]+)"/g)) expect(docs).toContain(`id="${id}"`);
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

test('the AOT study is discoverable and compares all three runtimes', async () => {
  const article = await Bun.file(`${output}/aot/index.html`).text();
  expect(page).toContain('href="/aot/"');
  expect(article).toContain('rel="canonical" href="https://medbun.org/aot/"');
  expect(await Bun.file(`${output}/sitemap.xml`).text()).toContain('<loc>https://medbun.org/aot/</loc>');
  expect(article).not.toMatch(/@@\w+@@/);
  for (const value of ['43.40', '52.64', '66.71', '41.87', '53.39', '61.48', '-1.8%']) {
    expect(article).toContain('>' + value + '<');
  }
});

function descendants(node: Bun.XML.Node, name: string): Bun.XML.Node[] {
  if (node.name === name) return [node];
  return node.children.flatMap(child => typeof child === 'object' && 'name' in child ? descendants(child, name) : []);
}

test('both release reports identify the image and benchmark run behind each results table', async () => {
  const readme = await Bun.file(`${import.meta.dir}/README.md`).text();
  for (const archive of [release, 'benchmarks/2026-12-19-release']) {
    expect(page).toContain(`/${archive}/REPORT.md"`);
    expect(readme).toContain(`(${archive}/REPORT.md)`);
    const report = await Bun.file(`${import.meta.dir}/${archive}/REPORT.md`).text();
    for (const arch of archs) {
      const dir = `${import.meta.dir}/${archive}/${arch}`;
      const host = await Bun.file(`${dir}/host.txt`).text();
      expect(host).toContain(`Linux ${arch.toUpperCase()}`);
      for (const field of ['Medbun image', 'Medbun checkout', 'Benchmark run']) {
        const value = host.split('\n').find(line => line.startsWith(field + ' '))?.slice(field.length + 1);
        expect(value).toBeTruthy();
        expect(report).toContain(value!);
      }
      expect(await Bun.file(`${dir}/results.md`).text()).toBe(tables(await readRows(dir)));
    }
  }
});

test('the headline and README report the r1 release benchmarks', async () => {
  const headline = 'Up to 1.79× the throughput and up to 86% less sampled server memory';
  expect(page.replaceAll(/<\/?strong>/g, '')).toContain(headline);
  const readme = await Bun.file(`${import.meta.dir}/README.md`).text();
  expect(readme).toContain(headline);
  const samples = await Promise.all(archs.map(arch => readRows(`${import.meta.dir}/${release}/${arch}`)));
  const labels = { patient: 'Patient read', search: 'Observation search', transaction: 'Three-write transaction', bot: 'VM Bot' };
  for (const kind of kinds) {
    const ratios = samples.map(rows => {
      const { bun, node } = rows[kind];
      return `${(bun.successRps.median / node.successRps.median).toFixed(2)}×`;
    });
    expect(readme).toContain(`| ${labels[kind]} | ${ratios.join(' | ')} |`);
  }
  for (const arch of archs) {
    expect(page).toContain(`/${release}/${arch}/results.md"`);
    expect(readme).toContain(`(${release}/${arch}/comparison.svg)`);
    expect(readme).toContain(`(${release}/${arch}/results.md)`);
    expect(readme).toContain(`https://medbun.org/?arch=${arch}#benchmarks`);
  }
});

test('both architectures render all r1 medians on shared scales', async () => {
  const sections = page.match(/<section id="\w+-metric-.*?<\/section>/gs)!;
  expect(sections).toHaveLength(8);
  const panels = sections.map(section => Bun.XML.parse(section, { compact: false }));
  const metrics = [['successRps', 1], ['serverCpuMsPerRequest', 2], ['serverWorkingSetMiB', 1], ['p95Ms', 1]] as const;
  const samples = [];
  for (const arch of archs) {
    const workloads = await readRows(`${import.meta.dir}/${release}/${arch}`);
    const rows = [workloads.patient, workloads.search, workloads.transaction, workloads.bot];
    samples.push({ arch, bars: rows.flatMap(row => [row.bun, row.node]) });
    expect(page).toContain(`name="arch" id="${arch}"`);
    const panel = panels.find(p => p.attributes.id === `${arch}-metric-0`)!;
    const memory = panels.find(p => p.attributes.id === `${arch}-metric-2`)!;
    expect(descendants(memory, 'strong').map(s => s.children[0])).toEqual(rows.map(row => {
      const factor = row.node.serverWorkingSetMiB.median / row.bun.serverWorkingSetMiB.median;
      return `${factor.toFixed(1)}× less`;
    }));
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
