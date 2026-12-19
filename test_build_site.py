import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parent
BUILD = ROOT / 'build_site.py'
DATA = ROOT / 'benchmarks' / '2026-12-19'
ARCHES = ('amd64', 'arm64')


class SiteTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        directory = tempfile.TemporaryDirectory()
        cls.addClassCleanup(directory.cleanup)
        cls.output = Path(directory.name) / 'public'
        subprocess.run([sys.executable, BUILD, cls.output], check=True)
        cls.page = (cls.output / 'index.html').read_text()

    def test_public_files_and_agent_prompt(self):
        self.assertEqual({p.name for p in self.output.iterdir()},
                         {'index.html', 'style.css', 'controls.js', 'mark.svg', 'sitemap.xml', 'llm.txt', 'llms.txt'})
        prompt = (self.output / 'llm.txt').read_text()
        self.assertIn('https://medbun.org/llm.txt', (self.output / 'llms.txt').read_text())
        self.assertIn('Leave production unchanged.', prompt)
        preview = re.search(r'<pre id="migration-prompt">.*?</pre>', self.page, re.S)
        self.assertEqual(ElementTree.fromstring(preview.group()).text, prompt)
        self.assertIn('data-copy="migration-prompt"', self.page)
        self.assertIn('rel="canonical" href="https://medbun.org/"', self.page)
        self.assertIn('<loc>https://medbun.org/</loc>', (self.output / 'sitemap.xml').read_text())
        self.assertNotRegex(self.page, r'@@\w+@@')

    def test_cloud_exports_identify_one_run_and_image(self):
        sources = []
        for arch in ARCHES:
            host = (DATA / arch / 'host.txt').read_text()
            self.assertIn(f'Linux {arch.upper()}, GitHub-hosted', host)
            self.assertIn('Medbun image ghcr.io/yllaw/medbun@sha256:', host)
            self.assertIn('Benchmark run https://github.com/yllaw/medbun/actions/runs/', host)
            sources.append([line for line in host.splitlines() if line.startswith(('Medbun ', 'Benchmark run '))])
            summary = json.loads((DATA / arch / 'summary.json').read_text())
            self.assertEqual((summary['requests'], summary['failures']), (75000, 0))
        self.assertEqual(sources[0], sources[1])

    def test_both_architectures_render_the_reviewed_medians_on_one_scale(self):
        sections = re.findall(r'<section id="\w+-metric-.*?</section>', self.page, re.S)
        self.assertEqual(len(sections), 8)
        panels = {p.get('id'): p for p in map(ElementTree.fromstring, sections)}
        metrics = [('successRps', 1), ('serverCpuMsPerRequest', 2), ('serverWorkingSetMiB', 1), ('p95Ms', 1)]
        samples = {}
        for arch in ARCHES:
            rows = json.loads((DATA / arch / 'summary.json').read_text())['workloads']
            samples[arch] = [rows[k][r] for k in ('patient', 'search', 'transaction', 'bot') for r in ('bun', 'node')]
            self.assertIn(f'name="arch" id="{arch}"', self.page)
            self.assertIn(f'/{arch}/results.md', self.page)
            self.assertIn(f'https://medbun.org/?arch={arch}#benchmarks', (ROOT / 'README.md').read_text())
            labels = [s.text for s in panels[f'{arch}-metric-0'].iter('strong')]
            for label, (bun, node) in zip(labels, zip(samples[arch][::2], samples[arch][1::2]), strict=True):
                b, n = bun['successRps'], node['successRps']
                overlap = max(b['min'], n['min']) <= min(b['max'], n['max'])
                self.assertEqual(label, 'Too close' if overlap else f"{b['median'] / n['median']:.2f}× Node")

        for index, (key, decimals) in enumerate(metrics):
            maximum = max(s[key]['max'] for bars in samples.values() for s in bars)
            for arch, bars in samples.items():
                with self.subTest(arch=arch, metric=key):
                    panel = panels[f'{arch}-metric-{index}']
                    self.assertEqual(panel.get('class'), f'panel {arch}')
                    self.assertTrue(panel.get('aria-label').startswith(arch.upper()))
                    medians = [s[key]['median'] for s in bars]
                    self.assertEqual([b.text for b in panel.iter('b')], [f'{m:.{decimals}f}' for m in medians])
                    self.assertEqual([i.get('style') for i in panel.iter('i')],
                                     [f'--width:{m / maximum:.2%}' for m in medians])

    def test_refuses_to_publish_unrelated_files(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            (output / 'private.txt').touch()
            result = subprocess.run([sys.executable, BUILD, output], capture_output=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertFalse((output / 'index.html').exists())
