#!/usr/bin/env python3
"""Check manual export and outgoing HTTP propagation through the image's actual preload chain."""
import json
from prototype import ROOT, ARTIFACTS, IMAGES, NETWORK, run
COLLECTOR = 'medbun-collector'
for runtime in ('node', 'bun'):
    label = f'{runtime}-canary'
    path = ARTIFACTS / f'{label}-telemetry.json'
    path.unlink(missing_ok=True)
    run('docker', 'run', '--detach', '--name', COLLECTOR, '--network', NETWORK,
        '--network-alias', 'collector', '--cpus', '0.5', '--memory', '256m',
        '--mount', f'type=bind,src={ROOT},dst=/prototype,readonly',
        '--mount', f'type=bind,src={ARTIFACTS},dst=/artifacts',
        '--entrypoint', 'node', IMAGES['node'], '/prototype/otel-collector.mjs', label)
    try:
        entry = json.loads(run('docker', 'image', 'inspect', '--format', '{{json .Config.Entrypoint}}', IMAGES[runtime]))
        print(run('docker', 'run', '--rm', '--network', NETWORK, '--cpus', '1', '--memory', '1g',
                  '--mount', f'type=bind,src={ROOT},dst=/prototype,readonly',
                  '--env', 'OTLP_TRACE_ENDPOINT=http://collector:4318/v1/traces',
                  '--env', 'OTEL_LOGS_EXPORTER=none',
                  '--env', 'OTEL_METRICS_EXPORTER=none',
                  '--entrypoint', runtime, IMAGES[runtime], *entry[1:-1], '/prototype/otel-canary.mjs'), flush=True)
        report = json.loads(path.read_text())
        scopes = report['scopes']
        if (report['decodeErrors'] or scopes.get('prototype-canary') != 1
                or scopes.get('@opentelemetry/instrumentation-http') != 1):
            raise RuntimeError(f'{runtime} failed the manual and outgoing HTTP span check')
        print(f'{runtime} exported one manual span and one HTTP child span', flush=True)
    finally:
        run('docker', 'stop', '--time', '5', COLLECTOR)
        run('docker', 'rm', COLLECTOR)
