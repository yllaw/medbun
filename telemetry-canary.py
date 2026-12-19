#!/usr/bin/env python3
"""Positive control for the SDK/export transport, separate from auto-instrumentation."""
from prototype import ROOT, ARTIFACTS, IMAGES, NETWORK, run
COLLECTOR = 'medbun-collector'
for runtime in ('node', 'bun'):
    label = f'{runtime}-canary'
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
                  '--entrypoint', runtime, IMAGES[runtime], *options, '/prototype/otel-canary.mjs'), flush=True)
        print((ARTIFACTS / f'{label}-telemetry.json').read_text(), flush=True)
    finally:
        run('docker', 'stop', '--time', '5', COLLECTOR)
        run('docker', 'rm', COLLECTOR)
