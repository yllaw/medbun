import { kinds, signed, type Rows } from '../summarize.ts';

export const workloads = { patient: 'Patient read', search: 'Search', transaction: 'Transaction', bot: 'VM Bot' };
export const metrics = [
  ['successRps', 'Throughput', 'valid requests/s', 1],
  ['serverCpuMsPerRequest', 'Server CPU', 'ms per request', 2],
  ['serverWorkingSetMiB', 'Server memory', 'working set, MiB', 1],
  ['p95Ms', 'p95 latency', 'milliseconds', 1],
] as const;
const tableMetrics = [
  ...metrics,
  ['p50Ms', 'p50 latency', 'milliseconds', 1],
  ['p99Ms', 'p99 latency', 'milliseconds', 1],
] as const;
export const runtimes = ['bun', 'node'] as const;
export const names = { bun: 'Medbun', node: 'Medplum on Node.js' };
const colors = { bun: '#ffc487', node: '#abbcff' };
type Range = Pick<Rows['patient']['bun']['successRps'], 'min' | 'median' | 'max'>;
type Metric = typeof metrics[number];

export function comparison(bun: Range, node: Range, key: Metric[0]) {
  const higher = key === 'successRps';
  if (bun.min <= node.max && node.min <= bun.max) return { label: 'Too close', color: '#c2c2d4', outcome: 'tie' };
  const ratio = bun.median / node.median;
  const gain = (ratio > 1) === higher;
  const difference = Math.abs(ratio - 1);
  const percent = difference < 0.01 ? '<1%' : `${(difference * 100).toFixed(0)}%`;
  const label = key === 'serverWorkingSetMiB'
    ? ratio < 1 ? `${(node.median / bun.median).toFixed(1)}× less` : `${ratio.toFixed(1)}× more`
    : higher ? `${ratio.toFixed(2)}× Node` : `${percent} ${ratio < 1 ? 'lower' : 'higher'}`;
  return { label, color: gain ? '#7ee6bf' : '#ff9b95', outcome: gain ? 'gain' : 'loss' };
}

export function maximum(rows: Rows, key: Metric[0]) {
  return Math.max(...kinds.flatMap(kind => runtimes.map(runtime => rows[kind][runtime][key].max)));
}

function panel(rows: Rows, index: number, [key, title, unit, decimals]: Metric) {
  const x = 16 + (index % 2) * 546;
  const y = 84 + Math.floor(index / 2) * 368;
  const higher = key === 'successRps';
  const direction = higher ? '↑ Higher' : '↓ Lower';
  const scale = 260 / maximum(rows, key);
  const lines = [
    `<g transform="translate(${x} ${y})">`,
    '<rect width="532" height="354" rx="16" fill="#20212e"/>',
    `<text x="24" y="39" class="title">${title}</text>`,
    `<text x="24" y="66" class="detail">${unit}</text>`,
    `<text x="509" y="40" class="detail" text-anchor="end">${direction} is better</text>`,
    '<path d="M24 82H508" stroke="#393949"/>',
  ];
  for (const [i, kind] of kinds.entries()) {
    const center = 120 + 65 * i;
    const { label, color } = comparison(rows[kind].bun[key], rows[kind].node[key], key);
    lines.push(
      `<text x="24" y="${center - 5}">${workloads[kind]}</text>`,
      `<text x="24" y="${center + 19}" fill="${color}" class="value">${Bun.escapeHTML(label)}</text>`,
    );
    for (const [j, runtime] of runtimes.entries()) {
      const value = rows[kind][runtime][key];
      const top = center - 20 + 24 * j;
      const width = (scale * value.median).toFixed(2);
      const lo = (164 + scale * value.min).toFixed(2);
      const hi = (164 + scale * value.max).toFixed(2);
      lines.push(
        `<rect x="164" y="${top}" width="260" height="15" rx="4" fill="#303141"/>`,
        `<rect x="164" y="${top}" width="${width}" height="15" rx="4" fill="url(#${runtime})"/>`,
        `<path d="M${lo} ${top + 3}v9m0-4.5H${hi}m0-4.5v9" stroke="#fff" stroke-width="1.5"/>`,
        `<text x="508" y="${top + 14}" text-anchor="end" fill="${colors[runtime]}" class="value">${value.median.toFixed(decimals)}</text>`,
      );
    }
  }
  return [...lines, '</g>'].join('\n');
}

export function chart(rows: Rows, release: string, engines: { bun: string; node: string }) {
  const parts = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1110 862" width="1110" height="862" role="img" aria-labelledby="title desc">
<title id="title">Medbun and the official Medplum server</title>
<desc id="desc">${rows.patient.bun.runs === 6 ? 'Six' : 'Five'}-run median throughput, CPU time, working set and p95 latency. Each pair shows Medbun above Node.js. Labels compare Medbun with Node.js, or say “Too close” when the observed ranges overlap. See the adjacent results table for values.</desc>
<defs>
  <linearGradient id="bun"><stop stop-color="#ff867a"/><stop offset="1" stop-color="#ffcd88"/></linearGradient>
  <linearGradient id="node"><stop stop-color="#767bcd"/><stop offset="1" stop-color="#a6bcff"/></linearGradient>
</defs>
<style>
text { font: 21px Arial, Helvetica, sans-serif }
.title { font-size: 28px; font-weight: bold }
.detail { font-size: 19px; fill: #c2c2d4 }
.value { font-size: 20px; font-variant-numeric: tabular-nums; font-weight: bold }
</style>
<rect width="1110" height="862" rx="24" fill="#14151f"/>
<g fill="#fcf7f2">`];
  parts.push(`<text x="40" y="52" class="title">Medplum ${Bun.escapeHTML(release)} benchmarks</text>`);
  for (const runtime of runtimes) {
    const x = runtime === 'bun' ? 520 : 795;
    const label = `${runtime === 'bun' ? 'Medbun' : 'Official'} · ${Bun.escapeHTML(engines[runtime])}`;
    parts.push(`<rect x="${x}" y="36" width="28" height="14" rx="4" fill="url(#${runtime})"/><text x="${x + 39}" y="50">${label}</text>`);
  }
  parts.push(...metrics.map((metric, index) => panel(rows, index, metric)));
  parts.push(`<text x="40" y="841" class="detail">Medbun vs Node.js · ${rows.patient.bun.runs === 6 ? 'Six' : 'Five'}-run medians · White marks show ranges · “Too close” means ranges overlap.</text>`);
  return [...parts, '</g>', '</svg>', ''].join('\n');
}

export function tables(rows: Rows) {
  const lines = [
    rows.patient.bun.runs === 6 ? '# Bundled AOT vs Node.js' : '# Paired results', '',
    'Values show the median and [minimum, maximum] of ' + (rows.patient.bun.runs === 6 ? 'six' : 'five') + ' runs per runtime. The change compares the Medbun median with the Node.js median. Only throughput favors higher values.', '',
  ];
  for (const [key, title, unit, decimals] of tableMetrics) {
    lines.push(`## ${title} in ${unit}`, '', '| Workload | Medbun | Medplum on Node.js | Change |', '| --- | ---: | ---: | ---: |');
    for (const kind of kinds) {
      const row = rows[kind];
      const cells = runtimes.map(runtime => {
        const value = row[runtime][key];
        return `${value.median.toFixed(decimals)} [${value.min.toFixed(decimals)}, ${value.max.toFixed(decimals)}]`;
      });
      const change = (row.bun[key].median / row.node[key].median - 1) * 100;
      lines.push(`| ${workloads[kind]} | ${cells.join(' | ')} | ${signed(change)}% |`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

export async function readRows(directory: string): Promise<Rows> {
  const { workloads: rows, failures }: { workloads: Rows; failures: number } =
    await Bun.file(`${directory}/summary.json`).json();
  if (failures !== 0 || kinds.some(k => runtimes.some(r => rows[k][r].runs !== 5))) {
    throw new Error('Expected five successful trials per workload and runtime');
  }
  return rows;
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  const check = args.includes('--check');
  const directory = args.find(arg => !arg.startsWith('-'));
  if (!directory || args.length !== (check ? 2 : 1)) throw new Error('Usage: benchmark-charts.ts [--check] DIRECTORY');
  const rows = await readRows(directory);
  const { readiness: node } = await Bun.file(`${directory}/run1-node-resources.json`).json();
  const { readiness: bun } = await Bun.file(`${directory}/run1-bun-resources.json`).json();
  const graphic = chart(rows, node.health.version.split('-')[0], { bun: bun.engine, node: node.engine });
  for (const [file, result] of [['comparison.svg', graphic], ['results.md', tables(rows)]]) {
    const path = `${directory}/${file}`;
    if (check) {
      if (await Bun.file(path).text() !== result) throw new Error(`Regenerate ${path} from summary.json`);
    } else {
      await Bun.write(path, result);
    }
  }
}
