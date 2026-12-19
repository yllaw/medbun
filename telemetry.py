#!/usr/bin/env python3
"""Exercise instrumented synthetic traffic against an isolated Medplum snapshot."""
import argparse
from concurrent.futures import ThreadPoolExecutor, wait
import json
import secrets
import time

from experiment import stats
from prototype import ROOT, ARTIFACTS, IMAGES, NETWORK, SERVER, PG, REDIS, restore, start, stop, client, run, sql
from verify_telemetry import verify

COLLECTOR = 'medbun-collector'


def sample():
    result = {}
    for kind, name in [('server', SERVER), ('postgres', PG), ('redis', REDIS)]:
        data = stats(name)
        memory = data['memory_stats']
        result[kind] = {
            'workingSetBytes': memory['usage'] - memory['stats'].get('inactive_file', 0),
            'cpuNs': data['cpu_stats']['cpu_usage']['total_usage'],
        }
    return result


def soak(runtime, seconds, clients):
    label = f'soak-{runtime}'
    path = ARTIFACTS / f'{label}-resources.json'
    before = int(sql('SELECT count(*) FROM "Observation"', 'medplum'))
    samples = []
    begin = time.monotonic()
    with ThreadPoolExecutor(max_workers=1) as executor:
        future = executor.submit(client, 'soak.mjs', runtime, str(seconds), str(clients))
        while True:
            samples.append({'seconds': round(time.monotonic() - begin, 2), **sample()})
            path.write_text(json.dumps(samples, indent=2))
            print(label, samples[-1], flush=True)
            if wait([future], timeout=30).done:
                break
        summary = json.loads(future.result())
    samples.append({'seconds': round(time.monotonic() - begin, 2), **sample()})
    path.write_text(json.dumps(samples, indent=2))
    after = int(sql('SELECT count(*) FROM "Observation"', 'medplum'))
    writes = 3 * summary['byKind']['transaction']['successes']
    if not summary['passed'] or after - before != writes:
        raise RuntimeError(f'{runtime} expected {writes} new Observations, found {after - before}')
    print(f'{runtime}: {summary["successes"]} validated requests, {writes} persisted Observations', flush=True)


def trial(runtime, seconds=0, clients=4):
    restore()
    trace_id = secrets.token_hex(16)
    parent = secrets.token_hex(8)
    label = f'soak-{runtime}' if seconds else f'telemetry-{runtime}'
    report_label = label if seconds else runtime
    path = ARTIFACTS / f'{report_label}-telemetry.json'
    path.unlink(missing_ok=True)
    run('docker', 'run', '--detach', '--name', COLLECTOR, '--network', NETWORK,
        '--network-alias', 'collector', '--cpus', '0.5', '--memory', '256m',
        '--mount', f'type=bind,src={ROOT},dst=/prototype,readonly',
        '--mount', f'type=bind,src={ARTIFACTS},dst=/artifacts',
        '--env', f'PROBE_TRACE_ID={trace_id}',
        '--entrypoint', 'node', IMAGES['node'], '/prototype/otel-collector.mjs', report_label)
    try:
        try:
            start(runtime, '1', telemetry=True)
            client('trace-probe.mjs', f'00-{trace_id}-{parent}-01')
            if seconds:
                soak(runtime, seconds, clients)
            else:
                for kind in ('patient', 'search', 'transaction', 'bot'):
                    print(client('bench.mjs', kind, '30', '4', label), flush=True)
            deadline = time.monotonic() + 75
            while time.monotonic() < deadline:
                if path.exists() and json.loads(path.read_text())['metricRequests']:
                    break
                time.sleep(1)
            time.sleep(3)
        finally:
            stop(label)
        report = json.loads(path.read_text())
        print(report['scopes'], report['metricRequests'], len(report['probe']), flush=True)
        verify(report, parent, json.loads((ARTIFACTS / f'{label}-exit.json').read_text()))
    finally:
        run('docker', 'rm', '-f', COLLECTOR)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--runtime', choices=IMAGES)
    parser.add_argument('--soak-seconds', type=int, default=0)
    parser.add_argument('--clients', type=int, default=4)
    args = parser.parse_args()
    if (args.soak_seconds and not 60 <= args.soak_seconds <= 3600) or not 1 <= args.clients <= 16:
        parser.error('Use 60 to 3600 seconds for a sustained run and 1 to 16 clients')
    for runtime in [args.runtime] if args.runtime else IMAGES:
        trial(runtime, args.soak_seconds, args.clients)
