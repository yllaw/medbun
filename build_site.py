"""Build the public site from the reviewed comparison and static assets."""
import argparse
from html import escape
import json
from pathlib import Path
import runpy
import shutil

ROOT = Path(__file__).resolve().parent
SITE = ROOT / 'site'
SUMMARY = ROOT / 'benchmarks' / '2026-12-18' / 'paired' / 'summary.json'
CHARTS = runpy.run_path(str(ROOT / 'tools' / 'benchmark-charts.py'))
ASSETS = ('style.css', 'copy.js', 'mark.svg', 'sitemap.xml')


def panels(rows):
    workloads = CHARTS['WORKLOADS']
    runtimes = CHARTS['RUNTIMES']
    for index, (key, title, unit, decimals) in enumerate(CHARTS['METRICS']):
        higher = key == 'successRps'
        direction = 'Higher' if higher else 'Lower'
        maximum = max(rows[k][r][key]['max'] for k in workloads for r in runtimes)
        yield f'<section id="metric-{index}" class="panel" aria-label="{escape(title)}">'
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
                       f'<i style="--width:{median / maximum:.2%}"></i><b>{median:.{decimals}f}</b></div>')
            yield '</div>'
        yield '</section>'


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    output = parser.parse_args().output
    if output.exists() and any(output.iterdir()):
        parser.error('Use an empty or new output directory')
    template = (SITE / 'index.html.in').read_text()
    if template.count('@@PANELS@@') != 1:
        parser.error('Expected one @@PANELS@@ in the site template')
    rows = json.loads(SUMMARY.read_text())['workloads']
    page = template.replace('@@PANELS@@', '\n'.join(panels(rows)))
    output.mkdir(parents=True, exist_ok=True)
    for asset in ASSETS:
        shutil.copyfile(SITE / asset, output / asset)
    (output / 'index.html').write_text(page)
