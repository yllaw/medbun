#!/usr/bin/env python3
"""Summarize only the five declared measured runs, never pilot/profile timings."""
import json
import sys
from pathlib import Path
from statistics import median
ROOT = Path(__file__).resolve().parent
ARTIFACTS = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT / 'artifacts'
SERVER = 'medbun-server'

def distribution(values):
    return {'median': median(values), 'min': min(values), 'max': max(values), 'values': values}

rows = {}
for runtime in ('node', 'bun'):
    for pair in range(1, 6):
        filename = ARTIFACTS / f'run{pair}-{runtime}-resources.json'
        if not filename.exists():
            continue
        data = json.loads(filename.read_text())
        for sample in data['workloads']:
            rows.setdefault((sample['kind'], runtime), []).append(sample)

summary = {'workloads': {}, 'requests': 0, 'failures': 0, 'hostLoads': []}
for kind in ('patient', 'search', 'transaction', 'bot'):
    comparison = {}
    for runtime in ('node', 'bun'):
        samples = rows.get((kind, runtime), [])
        if not samples:
            continue
        stats = {'runs': len(samples)}
        for field in ('successRps', 'p50Ms', 'p95Ms', 'p99Ms'):
            stats[field] = distribution([r[field] for r in samples])
        cpu_ms, memory_mib, core_usage, client_core_usage, database_core_usage, redis_core_usage, throttled_share = [], [], [], [], [], [], []
        for sample in samples:
            elapsed = sample['elapsedMs'] / 1000
            resources = sample['resources']
            before = resources['before'][SERVER]
            after = resources['after'][SERVER]
            seconds = (after['cpu_stats']['cpu_usage']['total_usage'] - before['cpu_stats']['cpu_usage']['total_usage']) / 1e9
            cpu_ms.append(seconds * 1000 / sample['successes'])
            core_usage.append(seconds / elapsed)
            memory = after['memory_stats']
            memory_mib.append((memory['usage'] - memory['stats'].get('inactive_file', 0)) / 1048576)
            client_core_usage.append(sum(sample['clientCpu'].values()) / 1e6 / elapsed)
            for name, values in [('medbun-postgres-1', database_core_usage), ('medbun-redis-1', redis_core_usage)]:
                values.append((resources['after'][name]['cpu_stats']['cpu_usage']['total_usage'] - resources['before'][name]['cpu_stats']['cpu_usage']['total_usage']) / 1e9 / elapsed)
            first = before['cpu_stats']['throttling_data']
            last = after['cpu_stats']['throttling_data']
            periods = last['periods'] - first['periods']
            throttled_share.append((last['throttled_periods'] - first['throttled_periods']) / periods if periods else 0)
            summary['requests'] += sample['requests']
            summary['failures'] += sample['failures']
            summary['hostLoads'].append(resources['hostLoadBefore'][0])
        for name, values in [('serverCpuMsPerRequest', cpu_ms), ('serverWorkingSetMiB', memory_mib), ('serverCores', core_usage), ('clientCores', client_core_usage), ('databaseCores', database_core_usage), ('redisCores', redis_core_usage), ('throttledPeriodShare', throttled_share)]:
            stats[name] = distribution(values)
        comparison[runtime] = stats
    if len(comparison) == 2:
        comparison['bunThroughputChangePercent'] = (comparison['bun']['successRps']['median'] / comparison['node']['successRps']['median'] - 1) * 100
    summary['workloads'][kind] = comparison

(ARTIFACTS / 'summary.json').write_text(json.dumps(summary, indent=2))
print('| Workload | Node requests/s, median [range] | Bun requests/s, median [range] | Bun change | Node / Bun p95 ms |')
print('|---|---:|---:|---:|---:|')
for kind, row in summary['workloads'].items():
    if len(row) < 3:
        continue
    cells = []
    for runtime in ('node', 'bun'):
        d = row[runtime]['successRps']
        cells.append(f"{d['median']:.1f} [{d['min']:.1f}–{d['max']:.1f}]")
    print(f"| {kind} | {cells[0]} | {cells[1]} | {row['bunThroughputChangePercent']:+.1f}% | {row['node']['p95Ms']['median']:.1f} / {row['bun']['p95Ms']['median']:.1f} |")
print(f"Validated requests: {summary['requests']}; failures: {summary['failures']}")
