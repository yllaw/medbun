#!/usr/bin/env python3
"""Separate compatibility check, excluded from performance measurements."""
import json
import time
from prototype import ROOT, ARTIFACTS, IMAGES, NETWORK, restore, start, stop, client, run
COLLECTOR = 'medbun-collector'
for runtime in ('node', 'bun'):
    restore()
    run('docker', 'run', '--detach', '--name', COLLECTOR, '--network', NETWORK,
        '--network-alias', 'collector', '--cpus', '0.5', '--memory', '256m',
        '--mount', f'type=bind,src={ROOT},dst=/prototype,readonly',
        '--mount', f'type=bind,src={ARTIFACTS},dst=/artifacts',
        '--entrypoint', 'node', IMAGES['node'], '/prototype/otel-collector.mjs', runtime)
    try:
        start(runtime, '1', telemetry=True)
        for kind in ('patient', 'search', 'transaction', 'bot'):
            print(client('bench.mjs', kind, '30', '4', f'telemetry-{runtime}'), flush=True)
        time.sleep(3)
        stop(f'telemetry-{runtime}')
        print((ARTIFACTS / f'{runtime}-telemetry.json').read_text(), flush=True)
    finally:
        run('docker', 'stop', '--time', '5', COLLECTOR)
        run('docker', 'rm', COLLECTOR)
