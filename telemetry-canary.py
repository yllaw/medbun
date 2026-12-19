#!/usr/bin/env python3
"""Positive control for the SDK/export transport, separate from auto-instrumentation."""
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
        options = ['--import', './packages/server/dist/otel/instrumentation.js'] if runtime == 'node' else ['--preload', './packages/server/dist/otel/instrumentation.js']
        print(run('docker', 'run', '--rm', '--network', NETWORK, '--cpus', '1', '--memory', '1g',
                  '--mount', f'type=bind,src={ROOT},dst=/prototype,readonly',
                  '--env', 'OTLP_TRACE_ENDPOINT=http://collector:4318/v1/traces',
                  '--env', 'OTEL_LOGS_EXPORTER=none',
                  '--env', 'OTEL_METRICS_EXPORTER=none',
                  '--entrypoint', runtime, IMAGES[runtime], *options, '/prototype/otel-canary.mjs'), flush=True)
        report = json.loads(path.read_text())
        if report['decodeErrors'] or report['scopes'].get('prototype-canary') != 1:
            raise RuntimeError(f'{runtime} failed the manual span export check')
        print(f'{runtime} exported one manual span', flush=True)
    finally:
        run('docker', 'stop', '--time', '5', COLLECTOR)
        run('docker', 'rm', COLLECTOR)
