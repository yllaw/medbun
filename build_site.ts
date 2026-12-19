import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { kinds, type Comparison, type Rows } from './summarize.ts';
import { comparison, maximum, metrics, names, readRows, runtimes, workloads } from './tools/benchmark-charts.ts';

const site = `${import.meta.dir}/site`;
const comparisons = `${import.meta.dir}/benchmarks/2026-12-19`;
const assets = ['style.css', 'mark.svg', 'sitemap.xml', 'llm.txt', 'llms.txt', 'medbun-share.png', 'apple-touch-icon.png'];

function readHighlight(row: Comparison) {
  const bun = row.bun.successRps;
  const node = row.node.successRps;
  const { outcome } = comparison(bun, node, true);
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
      const { outcome, label } = comparison(row.bun[key], row.node[key], higher);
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

export async function buildSite(output: string) {
  if (existsSync(output) && readdirSync(output).length) throw new Error('Use an empty or new output directory');
  const [amd64, arm64] = await Promise.all([readRows(`${comparisons}/amd64`), readRows(`${comparisons}/arm64`)]);
  const maxima = metrics.map(([key]) => Math.max(maximum(amd64, key), maximum(arm64, key)));
  const values = {
    PANELS: [...panels('amd64', amd64, maxima), ...panels('arm64', arm64, maxima)].join('\n'),
    PROMPT: Bun.escapeHTML(await Bun.file(`${site}/llm.txt`).text()),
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
}

if (import.meta.main) {
  const [output, ...extra] = Bun.argv.slice(2);
  if (!output || extra.length || output.startsWith('-')) throw new Error('Usage: build_site.ts OUTPUT');
  await buildSite(output);
}
