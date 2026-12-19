#!/usr/bin/env python3
"""Export validated benchmark counters or replay a published comparison offline."""
import argparse
import json
import math
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

COUNTS = {'patient': 5000, 'search': 1500, 'transaction': 500, 'bot': 500}
SUMMARY = Path(__file__).resolve().parents[1] / 'summarize.py'


def number(value):
    if type(value) not in (int, float) or not math.isfinite(value) or value < 0:
        raise ValueError('Expected a finite, nonnegative measurement')
    return value


def counters(raw):
    prefix, = [name.removesuffix('-server') for name in raw['before'] if name.endswith('-server')]
    out = {'hostLoadBefore': [number(raw['hostLoadBefore'][0])], 'before': {}, 'after': {}}
    for service in ('server', 'postgres-1', 'redis-1'):
        totals = []
        for phase in ('before', 'after'):
            stats = raw[phase][f'{prefix}-{service}']
            cpu = stats['cpu_stats']
            total = number(cpu['cpu_usage']['total_usage'])
            totals.append(total)
            usage = {'cpu_usage': {'total_usage': total}}
            out[phase][f'medbun-{service}'] = {'cpu_stats': usage}
            if service == 'server':
                usage['throttling_data'] = {k: number(cpu['throttling_data'][k])
                                            for k in ('periods', 'throttled_periods')}
        if totals[1] < totals[0] or (service == 'server' and totals[1] == totals[0]):
            raise ValueError(f'Invalid {service} CPU counters')
    start = out['before']['medbun-server']['cpu_stats']['throttling_data']
    end = out['after']['medbun-server']['cpu_stats']['throttling_data']
    if not 0 <= end['throttled_periods'] - start['throttled_periods'] <= end['periods'] - start['periods']:
        raise ValueError('Invalid server throttling counters')
    memory = raw['after'][f'{prefix}-server']['memory_stats']
    used = number(memory['usage'])
    inactive = number(memory['stats'].get('inactive_file', 0))
    if used <= inactive:
        raise ValueError('Expected a positive server working set')
    out['after']['medbun-server']['memory_stats'] = {'usage': used, 'stats': {'inactive_file': inactive}}
    return out


def validate_samples(path, row):
    client = json.loads(path.read_text())
    samples = client.pop('samples')
    if client != {k: v for k, v in row.items() if k != 'resources'} or client['errors']:
        raise ValueError(f'{path.name} differs from the measured batch or includes errors')
    times = sorted(number(s['ms']) for s in samples if s['ok'] is True)
    if len(times) != len(samples) or len(times) != row['requests']:
        raise ValueError(f'{path.name} includes failed or missing samples')
    if times[-1] != row['maxMs'] or times[-1] > row['elapsedMs']:
        raise ValueError(f'{path.name} has an inconsistent maximum latency')
    for p in (50, 95, 99):
        if times[math.ceil(len(times) * p / 100) - 1] != row[f'p{p}Ms']:
            raise ValueError(f'{path.name} has an incorrect p{p}')


def trial(directory, label, runtime, check):
    data = json.loads((directory / f'{label}-resources.json').read_text())
    ready = data['readiness']
    health = ready['health']
    version = health['version']
    if ready['runtime'] != runtime or not re.fullmatch(r'\d+\.\d+\.\d+-[a-f0-9]{7,40}', version):
        raise ValueError(f'{label} has an invalid runtime or version')
    if not all(health[k] is True for k in ('ok', 'redis', 'postgres')):
        raise ValueError(f'{label} failed readiness')
    engine = ready['engine'] if check else json.loads((directory / f'{runtime}-native.json').read_text())['runtime']
    if not re.fullmatch(runtime.title() + r' \d+\.\d+\.\d+', engine):
        raise ValueError(f'{label} has an invalid engine version')
    if not check:
        state = json.loads((directory / f'{label}-exit.json').read_text())
        if state['ExitCode'] != 0 or state['OOMKilled'] is not False:
            raise ValueError(f'{label} did not exit cleanly')

    workloads = []
    for (kind, count), row in zip(COUNTS.items(), data['workloads'], strict=True):
        batch = dict(label=label, kind=kind, requests=count, successes=count, failures=0, concurrency=16)
        if any(row[k] != v for k, v in batch.items()):
            raise ValueError(f'Expected {label} {kind} with {count} validated requests and 16 clients')
        elapsed = number(row['elapsedMs'])
        times = [number(row[f'p{p}Ms']) for p in (50, 95, 99)]
        if not 0 < times[0] <= times[1] <= times[2] <= elapsed or row['successRps'] != count * 1000 / elapsed:
            raise ValueError(f'Inconsistent timing for {label} {kind}')
        if not check:
            validate_samples(directory / f'{label}-{kind}.json', row)
        batch.update({k: row[k] for k in ('elapsedMs', 'successRps', 'p50Ms', 'p95Ms', 'p99Ms')})
        batch['clientCpu'] = {k: number(row['clientCpu'][k]) for k in ('user', 'system')}
        batch['resources'] = counters(row['resources'])
        workloads.append(batch)
    status = {'ok': True, 'postgres': True, 'redis': True, 'version': version}
    clean = {'readiness': {'runtime': runtime, 'engine': engine, 'health': status}, 'workloads': workloads}
    if check and clean != data:
        raise ValueError(f'{label} contains unexpected data')
    return clean


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true', help='verify OUTPUT without the original artifacts')
    parser.add_argument('artifacts', nargs='?', type=Path, metavar='ARTIFACTS')
    parser.add_argument('output', type=Path, metavar='OUTPUT')
    args = parser.parse_args()
    if args.check != (args.artifacts is None):
        parser.error('Use ARTIFACTS OUTPUT to export or --check OUTPUT to verify')
    if not args.check and args.output.exists() and any(args.output.iterdir()):
        parser.error('Export requires an empty or new directory')

    with tempfile.TemporaryDirectory() as directory:
        tmp = Path(directory)
        versions = set()
        engines = set()
        for pair in range(1, 6):
            for runtime in ('node', 'bun'):
                label = f'run{pair}-{runtime}'
                data = trial(args.artifacts or args.output, label, runtime, args.check)
                versions.add(data['readiness']['health']['version'])
                engines.add(data['readiness']['engine'])
                (tmp / f'{label}-resources.json').write_text(json.dumps(data, indent=2) + '\n')
        if len(versions) != 1 or len(engines) != 2:
            raise ValueError('Measured images used inconsistent Medplum or runtime versions')
        subprocess.run([sys.executable, str(SUMMARY), tmp], check=True)
        if args.check:
            if (tmp / 'summary.json').read_bytes() != (args.output / 'summary.json').read_bytes():
                parser.error('Published summary differs from its measured counters')
        else:
            args.output.mkdir(parents=True, exist_ok=True)
            for path in tmp.iterdir():
                shutil.copyfile(path, args.output / path.name)


if __name__ == '__main__':
    main()
