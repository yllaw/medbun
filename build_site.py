"""Build the public site from reviewed comparisons and static assets."""
import argparse
from html import escape
import json
from pathlib import Path
import runpy
import shutil

ROOT = Path(__file__).resolve().parent
SITE = ROOT / 'site'
COMPARISONS = ROOT / 'benchmarks' / '2026-12-19'
CHARTS = runpy.run_path(str(ROOT / 'tools' / 'benchmark-charts.py'))
ASSETS = ('style.css', 'controls.js', 'mark.svg', 'sitemap.xml', 'llm.txt', 'llms.txt',
          'medbun-share.png', 'apple-touch-icon.png')


def read_highlight(row):
    bun = row['bun']['successRps']
    node = row['node']['successRps']
    label, _ = CHARTS['comparison'](bun, node, True)
    takeaway = ('The trial ranges overlap.' if label == 'Too close' else
                f"That’s <strong>{bun['median'] / node['median']:.2f}× the throughput</strong>.")
    return (f"Medbun served {bun['median']:.1f} Patient reads per second compared with "
            f"{node['median']:.1f} for the official Node.js image. {takeaway}")


def panels(arch, rows, maxima):
    workloads = CHARTS['WORKLOADS']
    runtimes = CHARTS['RUNTIMES']
    for index, (key, title, unit, decimals) in enumerate(CHARTS['METRICS']):
        higher = key == 'successRps'
        direction = 'Higher' if higher else 'Lower'
        yield (f'<section id="{arch}-metric-{index}" class="panel {arch}" '
               f'aria-label="{arch.upper()} {escape(title)}">')
        if not unit.startswith('ms '):
            unit = unit[0].upper() + unit[1:]
        yield f'<p class="unit">{escape(unit)} · {direction} is better</p>'
        for kind, name in workloads.items():
            row = rows[kind]
            bun, node = row['bun'][key], row['node'][key]
            label, _ = CHARTS['comparison'](bun, node, higher)
            outcome = 'gain' if (bun['median'] > node['median']) == higher else 'loss'
            if label == 'Too close':
                outcome = 'tie'
            yield (f'<div class="row"><div class="row-label"><h3>{escape(name)}</h3>'
                   f'<strong class="{outcome}">{escape(label)}</strong></div>')
            for runtime, (engine, _) in runtimes.items():
                median = row[runtime][key]['median']
                yield (f'<div class="bar {escape(runtime)}"><span class="sr-only">{escape(engine)}</span>'
                       f'<i style="--width:{median / maxima[key]:.2%}"></i><b>{median:.{decimals}f}</b></div>')
            yield '</div>'
        yield '</section>'


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    output = parser.parse_args().output
    if output.exists() and any(output.iterdir()):
        parser.error('Use an empty or new output directory')
    template = (SITE / 'index.html.in').read_text()
    comparisons = {arch: json.loads((COMPARISONS / arch / 'summary.json').read_text())['workloads']
                   for arch in ('amd64', 'arm64')}
    maxima = {
        key: max(rows[k][r][key]['max'] for rows in comparisons.values()
                 for k in CHARTS['WORKLOADS'] for r in CHARTS['RUNTIMES'])
        for key, *_ in CHARTS['METRICS']
    }
    charts = (part for arch, rows in comparisons.items() for part in panels(arch, rows, maxima))
    values = {'PANELS': '\n'.join(charts), 'PROMPT': escape((SITE / 'llm.txt').read_text())}
    for arch, rows in comparisons.items():
        values[f'{arch.upper()}_READS'] = read_highlight(rows['patient'])
    page = template
    for name, value in values.items():
        marker = f'@@{name}@@'
        if page.count(marker) != 1:
            parser.error(f'Expected one {marker} in the site template')
        page = page.replace(marker, value)
    output.mkdir(parents=True, exist_ok=True)
    for asset in ASSETS:
        shutil.copyfile(SITE / asset, output / asset)
    (output / 'index.html').write_text(page)
