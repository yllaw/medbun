#!/usr/bin/env python3
"""Render a GitHub-friendly comparison from a verified paired benchmark."""
import argparse
import json
from pathlib import Path
from xml.sax.saxutils import escape

WORKLOADS = {'patient': 'Patient read', 'search': 'Search', 'transaction': 'Transaction', 'bot': 'VM Bot'}
METRICS = [
    ('successRps', 'Throughput', 'valid requests/s', 1),
    ('serverCpuMsPerRequest', 'Server CPU', 'ms per request', 2),
    ('serverWorkingSetMiB', 'Server memory', 'working set, MiB', 1),
    ('p95Ms', 'p95 latency', 'milliseconds', 1),
]
RUNTIMES = {'bun': ('Medbun', '#ffc487'), 'node': ('Medplum on Node.js', '#abbcff')}


def comparison(bun, node, higher):
    if bun['min'] <= node['max'] and node['min'] <= bun['max']:
        return 'Too close', '#c2c2d4'
    ratio = bun['median'] / node['median']
    color = '#7ee6bf' if (ratio > 1) == higher else '#ff9b95'
    if higher:
        return f'{ratio:.2f}× Node', color
    direction = 'lower' if ratio < 1 else 'higher'
    difference = abs(ratio - 1)
    percent = '<1%' if difference < 0.01 else f'{difference:.0%}'
    return f'{percent} {direction}', color


def panel(rows, index, key, title, unit, decimals):
    x, y = 16 + (index % 2) * 546, 84 + (index // 2) * 368
    higher = key == 'successRps'
    arrow, direction = ('↑', 'Higher') if higher else ('↓', 'Lower')
    max_value = max(rows[k][r][key]['max'] for k in WORKLOADS for r in RUNTIMES)
    scale = 260 / max_value
    lines = [
        f'<g transform="translate({x} {y})">',
        '<rect width="532" height="354" rx="16" fill="#20212e"/>',
        f'<text x="24" y="39" class="title">{title}</text>',
        f'<text x="24" y="66" class="detail">{unit}</text>',
        f'<text x="509" y="40" class="detail" text-anchor="end">{arrow} {direction} is better</text>',
        '<path d="M24 82H508" stroke="#393949"/>',
    ]
    for i, (kind, name) in enumerate(WORKLOADS.items()):
        center = 120 + 65 * i
        label, accent = comparison(rows[kind]['bun'][key], rows[kind]['node'][key], higher)
        lines.append(f'<text x="24" y="{center - 5}">{name}</text>')
        lines.append(f'<text x="24" y="{center + 19}" fill="{accent}" class="value">{escape(label)}</text>')
        for j, (runtime, (_, color)) in enumerate(RUNTIMES.items()):
            value = rows[kind][runtime][key]
            top = center - 20 + 24 * j
            width = scale * value['median']
            lo, hi = (164 + scale * value[bound] for bound in ('min', 'max'))
            lines.extend([
                f'<rect x="164" y="{top}" width="260" height="15" rx="4" fill="#303141"/>',
                f'<rect x="164" y="{top}" width="{width:.2f}" height="15" rx="4" fill="url(#{runtime})"/>',
                f'<path d="M{lo:.2f} {top + 3}v9m0-4.5H{hi:.2f}m0-4.5v9" stroke="#fff" stroke-width="1.5"/>',
                f'<text x="508" y="{top + 14}" text-anchor="end" fill="{color}" class="value">'
                f'{value["median"]:.{decimals}f}</text>',
            ])
    return '\n'.join(lines + ['</g>'])


def chart(rows, release, engines):
    parts = ['''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1110 862" width="1110" height="862" role="img" aria-labelledby="title desc">
<title id="title">Medbun and the official Medplum server</title>
<desc id="desc">Five-run median throughput, CPU time, working set and p95 latency. Each pair shows Medbun above Node.js. Labels compare Medbun with Node.js, or say “Too close” when the observed ranges overlap. See the adjacent results table for values.</desc>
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
<g fill="#fcf7f2">''']
    parts.append(f'<text x="40" y="52" class="title">Medplum {escape(release)} benchmarks</text>')
    for x, runtime in zip((520, 795), RUNTIMES):
        name = ('Medbun' if runtime == 'bun' else 'Official') + ' · ' + escape(engines[runtime])
        parts.append(f'<rect x="{x}" y="36" width="28" height="14" rx="4" fill="url(#{runtime})"/>'
                     f'<text x="{x + 39}" y="50">{name}</text>')
    parts.extend(panel(rows, i, *metric) for i, metric in enumerate(METRICS))
    parts.append('<text x="40" y="841" class="detail">Medbun vs Node.js · Five-run medians · White marks show ranges · “Too close” means ranges overlap.</text>')
    return '\n'.join(parts + ['</g>', '</svg>', ''])


def tables(rows):
    lines = ['# Paired results', '', 'Values show the median and [minimum, maximum] of five runs per runtime. '
             'The change compares the Medbun median with the Node.js median. '
             'Only throughput favors higher values.', '']
    for key, title, unit, decimals in METRICS + [('p50Ms', 'p50 latency', 'milliseconds', 1),
                                               ('p99Ms', 'p99 latency', 'milliseconds', 1)]:
        lines.extend([f'## {title} in {unit}', '', '| Workload | Medbun | Medplum on Node.js | Change |',
                      '| --- | ---: | ---: | ---: |'])
        for kind, name in WORKLOADS.items():
            row = rows[kind]
            cells = []
            for runtime in RUNTIMES:
                value = row[runtime][key]
                middle, lo, hi = (f'{value[field]:.{decimals}f}' for field in ('median', 'min', 'max'))
                cells.append(f'{middle} [{lo}, {hi}]')
            change = (row['bun'][key]['median'] / row['node'][key]['median'] - 1) * 100
            lines.append(f'| {name} | {cells[0]} | {cells[1]} | {change:+.1f}% |')
        lines.append('')
    return '\n'.join(lines)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path)
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    data = json.loads((args.directory / 'summary.json').read_text())
    rows = data['workloads']
    if data['failures'] or any(rows[k][r]['runs'] != 5 for k in WORKLOADS for r in RUNTIMES):
        parser.error('Expected five successful trials per workload and runtime')
    runs = {r: json.loads((args.directory / f'run1-{r}-resources.json').read_text())['readiness'] for r in RUNTIMES}
    version = runs['node']['health']['version'].split('-')[0]
    graphic = chart(rows, version, {r: run['engine'] for r, run in runs.items()})
    for filename, result in [('comparison.svg', graphic), ('results.md', tables(rows))]:
        path = args.directory / filename
        if args.check:
            if not path.is_file() or path.read_text() != result:
                parser.error(f'Regenerate {path} from summary.json')
        else:
            path.write_text(result)
