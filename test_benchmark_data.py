import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parent
TOOL = ROOT / 'tools' / 'benchmark-data.py'
CHARTS = ROOT / 'tools' / 'benchmark-charts.py'


class BenchmarkDataTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.source = shutil.copytree(ROOT / 'benchmarks' / '2026-10-28', Path(temp.name) / 'source')
        self.output = Path(temp.name) / 'output'

    def run_tool(self, *args, valid=True):
        result = subprocess.run([sys.executable, TOOL, *args], capture_output=True, text=True)
        self.assertEqual(result.returncode == 0, valid, result.stderr)

    def test_publish_and_replay_without_host_data(self):
        path = self.source / 'run1-bun-resources.json'
        data = json.loads(path.read_text().replace('medbun-', 'local-project-'))
        data['readiness']['health']['hostname'] = 'local-project-host'
        path.write_text(json.dumps(data))
        self.run_tool(self.source, self.output)
        self.assertEqual(len(list(self.output.iterdir())), 11)
        for file in self.output.iterdir():
            self.assertNotIn('local-project', file.read_text())
        summary = self.output / 'summary.json'
        self.assertEqual(summary.read_bytes(), (self.source / 'summary.json').read_bytes())
        self.run_tool('--check', self.output)
        summary.write_text('{}')
        self.run_tool('--check', self.output, valid=False)
        self.assertEqual(summary.read_text(), '{}')

    def test_failed_sample_prevents_export_even_when_aggregates_claim_success(self):
        path = self.source / 'run1-node-patient.json'
        data = json.loads(path.read_text())
        data['samples'][0]['ok'] = False
        path.write_text(json.dumps(data))
        self.run_tool(self.source, self.output, valid=False)
        self.assertFalse(self.output.exists())

    def test_figure_reports_measured_versions_and_rejects_stale_labels(self):
        self.run_tool(self.source, self.output)
        command = [sys.executable, CHARTS, self.output]
        subprocess.run(command, check=True)
        path = self.output / 'comparison.svg'
        figure = ElementTree.parse(path)
        labels = list(figure.getroot().itertext())
        self.assertIn('Medbun · Bun 1.4.4', labels)
        self.assertIn('Official · Node 24.22.1', labels)
        self.assertIn('439.6', labels)
        self.assertIn('295.7', labels)
        self.assertIn('1.49× Node', labels)
        subprocess.run([*command, '--check'], check=True)
        path.write_text(path.read_text().replace('439.6', '123.4'))
        result = subprocess.run([*command, '--check'], capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('comparison.svg', result.stderr)

    def test_callouts_compare_unrounded_medians_and_flag_overlapping_ranges(self):
        self.run_tool(self.source, self.output)
        summary = self.output / 'summary.json'
        data = json.loads(summary.read_text())
        row = data['workloads']['patient']
        row['bun']['successRps'] = dict(min=14, median=14.96, max=16)
        row['node']['successRps'] = dict(min=9, median=10.04, max=11)
        row['bun']['serverCpuMsPerRequest'] = dict(min=2.3, median=2.4, max=2.5)
        row['node']['serverCpuMsPerRequest'] = dict(min=1.9, median=2, max=2.1)
        row['bun']['serverWorkingSetMiB'] = dict(min=300, median=320, max=340)
        row['node']['serverWorkingSetMiB'] = dict(min=380, median=400, max=420)
        row['bun']['p95Ms'] = dict(min=90, median=95, max=100)
        row['node']['p95Ms'] = dict(min=100, median=105, max=110)
        summary.write_text(json.dumps(data))
        subprocess.run([sys.executable, CHARTS, self.output], check=True)
        figure = ElementTree.parse(self.output / 'comparison.svg')
        labels = [element.text for element in figure.findall('.//{*}text')]
        self.assertEqual([labels[i + 1] for i, label in enumerate(labels) if label == 'Patient read'],
                         ['1.49× Node', '20% higher', '20% lower', 'Too close'])
