import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { IMAGE } from './release.ts';
import { kinds, type Comparison, type Rows } from './summarize.ts';
import { comparison, maximum, metrics, names, readRows, runtimes, workloads } from './tools/benchmark-charts.ts';
import { bundled } from './tools/bundled-results.ts';

const site = `${import.meta.dir}/site`;
const release = `${import.meta.dir}/benchmarks/2026-12-20-r1`;

const assets = ['style.css', 'mark.svg', 'sitemap.xml', 'llm.txt', 'llms.txt', 'medbun-share.png', 'apple-touch-icon.png'];

function releaseHighlight(rows: Comparison[]) {
  const throughput = Math.max(...rows.map(({ bun, node }) => bun.successRps.median / node.successRps.median));
  const reduction = Math.max(...rows.map(({ bun, node }) =>
    100 * (1 - bun.serverWorkingSetMiB.median / node.serverWorkingSetMiB.median)));
  return `Up to <strong>${throughput.toFixed(2)}× the throughput</strong> and up to ` +
    `<strong>${reduction.toFixed(0)}% less sampled server memory</strong> than the official Node.js image on half a CPU.`;
}

function readHighlight(row: Comparison) {
  const bun = row.bun.successRps;
  const node = row.node.successRps;
  const { outcome } = comparison(bun, node, 'successRps');
  const takeaway = outcome === 'tie' ? 'The trial ranges overlap.'
    : `That’s <strong>${(bun.median / node.median).toFixed(2)}× the throughput</strong>.`;
  return `Medbun served ${bun.median.toFixed(1)} Patient reads per second compared with ` +
    `${node.median.toFixed(1)} for the official Node.js image. ${takeaway}`;
}

function* panels(arch: string, rows: Rows, maxima: number[]) {
  for (const [index, [key, title, unit, decimals]] of metrics.entries()) {
    const higher = key === 'successRps';
    const direction = higher ? 'Higher' : 'Lower';
    yield `<section id="${arch}-metric-${index}" class="panel ${arch}" aria-label="${arch.toUpperCase()} ${title}">`;
    const displayUnit = unit.startsWith('ms ') ? unit : unit[0].toUpperCase() + unit.slice(1);
    yield `<p class="unit">${displayUnit} · ${direction} is better</p>`;
    for (const kind of kinds) {
      const row = rows[kind];
      const { outcome, label } = comparison(row.bun[key], row.node[key], key);
      yield `<div class="row"><div class="row-label"><h3>${workloads[kind]}</h3>` +
        `<strong class="${outcome}">${Bun.escapeHTML(label)}</strong></div>`;
      for (const runtime of runtimes) {
        const median = row[runtime][key].median;
        const width = (median / maxima[index] * 100).toFixed(2);
        yield `<div class="bar ${runtime}"><span class="sr-only">${names[runtime]}</span>` +
          `<i style="--width:${width}%"></i><b>${median.toFixed(decimals)}</b></div>`;
      }
      yield '</div>';
    }
    yield '</section>';
  }
}

async function migrationPage() {
  const guide = await Bun.file(`${import.meta.dir}/docs/migration.md`).text();
  const template = await Bun.file(`${site}/docs.html.in`).text();
  const base = 'https://github.com/yllaw/medbun/blob/main/docs/';
  let command = 0;
  const html = Bun.markdown.html(guide, { headings: { ids: true } })
    .replace(/href="([^"]+)"/g, (_, href) => `href="${new URL(href, base).href}"`)
    .replace(/<pre><code class="language-sh">([^]+?)<\/code><\/pre>/g, (_, code) => {
      const id = 'command-' + ++command;
      return `<div class="snippet"><pre><code id="${id}">${code}</code></pre>
        <button hidden data-copy="${id}" aria-label="Copy commands ${command}">Copy</button>
        <span role="status" class="copy-status"></span></div>`;
    });
  const sections = [...html.matchAll(/<h2 id="([^"]+)">([^<]+)<\/h2>/g)]
    .map(([, id, title]) => `<a href="#${id}">${title}</a>`).join('\n');
  return template.replace('@@SECTIONS@@', sections).replace('@@GUIDE@@', () => html);
}

export async function buildSite(output: string) {
  if (existsSync(output) && readdirSync(output).length) throw new Error('Use an empty or new output directory');
  const [amd64, arm64] = await Promise.all([readRows(`${release}/amd64`), readRows(`${release}/arm64`)]);
  const maxima = metrics.map(([key]) => Math.max(maximum(amd64, key), maximum(arm64, key)));
  const values = {
    IMAGE,
    PANELS: [...panels('amd64', amd64, maxima), ...panels('arm64', arm64, maxima)].join('\n'),
    PROMPT: Bun.escapeHTML(await Bun.file(`${site}/llm.txt`).text()),
    RELEASE_HIGHLIGHT: releaseHighlight([...Object.values(amd64), ...Object.values(arm64)]),
    AMD64_READS: readHighlight(amd64.patient),
    ARM64_READS: readHighlight(arm64.patient),
  };
  let page = await Bun.file(`${site}/index.html.in`).text();
  for (const [name, value] of Object.entries(values)) {
    const marker = `@@${name}@@`;
    const parts = page.split(marker);
    if (parts.length !== 2) throw new Error(`Expected one ${marker} in the site template`);
    page = parts.join(value);
  }
  const bundle = await Bun.build({ entrypoints: [`${site}/controls.ts`], target: 'browser', minify: true });
  mkdirSync(output, { recursive: true });
  for (const asset of assets) copyFileSync(`${site}/${asset}`, `${output}/${asset}`);
  await Bun.write(`${output}/controls.js`, bundle.outputs[0]);
  await Bun.write(`${output}/index.html`, page);
  await Bun.write(`${output}/docs/index.html`, await migrationPage());
  const article = await Bun.file(`${site}/aot.html.in`).text();
  const [x86, arm] = await Promise.all([bundled('amd64'), bundled('arm64')]);
  const results = [x86, arm].map(({aot, jit}, i) => {
    const arch = i === 0 ? 'AMD64' : 'ARM64';
    const rows = kinds.map(kind => {
      const values = [aot[kind].node, jit[kind].bun, aot[kind].bun].map(s => s.successRps.median);
      const delta = (values[2] / values[1] - 1) * 100;
      const change = Math.abs(delta) < 0.05 ? 'Even' : (delta > 0 ? '+' : '') + delta.toFixed(1) + '%';
      return `<tr><th scope="row">${workloads[kind]}</th>${values.map(n => '<td>' + n.toFixed(2) + '</td>').join('')}<td>${change}</td></tr>`;
    });
    return `<div class="scroll"><table><caption>${arch} · requests per second</caption>
      <thead><tr><th>Workload</th><th>Node.js</th><th>Bun JIT</th><th>Bundled AOT</th><th>AOT vs JIT</th></tr></thead>
      <tbody>${rows.join('')}</tbody></table></div>`;
  });
  await Bun.write(`${output}/aot/index.html`, article.replace('@@RESULTS@@', results.join('\n')));
}

if (import.meta.main) {
  const [output, ...extra] = Bun.argv.slice(2);
  if (!output || extra.length || output.startsWith('-')) throw new Error('Usage: build_site.ts OUTPUT');
  await buildSite(output);
}
