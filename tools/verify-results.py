#!/usr/bin/env python3
"""Validate published evidence without changing it or starting services."""
import json
import math
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / 'benchmarks' / '2026-10-28'
COUNTS = {'patient': 5000, 'search': 1500, 'transaction': 500, 'bot': 500}
total = 0
for runtime in ('node', 'bun'):
    for pair in range(1, 6):
        state = json.loads((DATA / f'run{pair}-{runtime}-exit.json').read_text())
        assert state['ExitCode'] == 0 and not state['OOMKilled']
        trial = json.loads((DATA / f'run{pair}-{runtime}-resources.json').read_text())
        assert {row['kind'] for row in trial['workloads']} == set(COUNTS)
        for row in trial['workloads']:
            label = f'run{pair}-{runtime}'
            kind = row['kind']
            sample = json.loads((DATA / f'{label}-{kind}.json').read_text())
            assert row['label'] == sample['label'] == label
            assert row['requests'] == row['successes'] == len(sample['samples']) == COUNTS[kind]
            assert row['failures'] == 0 and not row['errors']
            assert all(item['ok'] and item['ms'] >= 0 for item in sample['samples'])
            assert math.isclose(row['successRps'], COUNTS[kind] * 1000 / row['elapsedMs'])
            latencies = sorted(item['ms'] for item in sample['samples'])
            for name, quantile in [('p50Ms', 0.5), ('p95Ms', 0.95), ('p99Ms', 0.99)]:
                expected = latencies[math.ceil(len(latencies) * quantile) - 1]
                assert row[name] == sample[name] == expected
            total += row['requests']
assert total == 75000

expected = json.loads((DATA / 'summary.json').read_text())
with tempfile.TemporaryDirectory() as directory:
    for path in DATA.glob('run*-resources.json'):
        shutil.copyfile(path, Path(directory) / path.name)
    subprocess.run([sys.executable, str(ROOT / 'summarize.py'), directory], check=True, stdout=subprocess.DEVNULL)
    actual = json.loads((Path(directory) / 'summary.json').read_text())
    assert actual == expected, 'Published summary differs from its raw measurements'

for runtime in ('node', 'bun'):
    smoke = json.loads((DATA / f'{runtime}-smoke.log').read_text().splitlines()[-1])
    assert smoke['passed'] == len(smoke['checks']) == 9
    canary = json.loads((DATA / f'{runtime}-canary-telemetry.json').read_text())
    assert canary['scopes']['prototype-canary'] == 1 and not canary['decodeErrors']
assert json.loads((DATA / 'node-telemetry.json').read_text())['scopes']['@opentelemetry/instrumentation-http'] == 124
assert not json.loads((DATA / 'bun-telemetry.json').read_text())['scopes']
print('Verified 40 measured batches, 75000 successful requests, exact summary replay and compatibility evidence.')
