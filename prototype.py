#!/usr/bin/env python3
"""Operate only this synthetic Docker project; never reads production configuration."""
import json
import os
from pathlib import Path
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parent
ARTIFACTS = ROOT / 'artifacts'
BINARY = ROOT / 'binary-storage'
IMAGE = 'medbun:5.2.9-bun1.4.4'
SERVER = 'medbun-server'
PG = 'medbun-postgres-1'
REDIS = 'medbun-redis-1'
NETWORK = 'medbun-isolated'

for directory in (ARTIFACTS, BINARY):
    directory.mkdir(exist_ok=True)
    directory.chmod(0o777)

def run(*args, check=True):
    result = subprocess.run(list(args), cwd=ROOT, capture_output=True, text=True)
    if check and result.returncode:
        raise RuntimeError(f'{args[:3]}: {result.stdout}\n{result.stderr}')
    return result.stdout.strip()

def sql(query, database='postgres'):
    return run('docker', 'exec', PG, 'psql', '-U', 'prototype', '-d', database, '-At', '-v', 'ON_ERROR_STOP=1', '-c', query)

def stop(label='last'):
    if run('docker', 'ps', '-aq', '--filter', f'name=^/{SERVER}$'):
        run('docker', 'stop', '--time', '35', SERVER)
        logs = subprocess.run(['docker', 'logs', SERVER], capture_output=True, text=True)
        (ARTIFACTS / f'{label}-server.log').write_text(logs.stdout + logs.stderr)
        (ARTIFACTS / f'{label}-exit.json').write_text(run('docker', 'inspect', '--format', '{{json .State}}', SERVER))
        run('docker', 'rm', SERVER)

def start(runtime, cpus='0.5', profile=False, telemetry=False):
    assert runtime in ('node', 'bun')
    args = ['docker', 'run', '--detach', '--name', SERVER,
            '--network', NETWORK, '--network-alias', 'server', '--cpus', cpus, '--memory', '2g',
            '--mount', f'type=bind,src={ROOT}/server-config.json,dst=/prototype/server-config.json,readonly',
            '--mount', f'type=bind,src={BINARY},dst=/tmp/prototype-binary',
            '--mount', f'type=bind,src={ARTIFACTS},dst=/artifacts']
    if telemetry:
        args += ['--env', 'OTLP_TRACE_ENDPOINT=http://collector:4318/v1/traces',
                 '--env', 'OTLP_METRICS_ENDPOINT=http://collector:4318/v1/metrics',
                 '--env', 'OTEL_BSP_SCHEDULE_DELAY=1000', '--env', 'OTEL_METRIC_EXPORT_INTERVAL=1000']
    args += ['--entrypoint', runtime, IMAGE]
    if profile:
        args += ['--cpu-prof', '--cpu-prof-dir=/artifacts']
    if runtime == 'node':
        args += ['--experimental-loader=@opentelemetry/instrumentation/hook.mjs', '--import', './packages/server/dist/otel/instrumentation.js']
    else:
        args += ['--preload', './packages/server/dist/otel/instrumentation.js']
    args += ['packages/server/dist/index.js', 'file:/prototype/server-config.json']
    before = time.monotonic()
    run(*args)
    for attempt in range(180):
        state = run('docker', 'inspect', '--format', '{{.State.Running}}', SERVER)
        if state != 'true':
            raise RuntimeError(run('docker', 'logs', SERVER, check=False))
        health = run('docker', 'exec', SERVER, 'node', '-e',
                    'fetch("http://localhost:8103/healthcheck").then(async r=>{if(!r.ok)process.exit(1);console.log(await r.text())}).catch(()=>process.exit(1))', check=False)
        if health:
            result = {'runtime': runtime, 'startupSeconds': time.monotonic() - before, 'health': json.loads(health)}
            print(json.dumps(result), flush=True)
            return result
        time.sleep(1)
    raise RuntimeError('Prototype readiness timed out')

def client(script, *args):
    return run('docker', 'run', '--rm', '--name', 'medbun-client',
               '--network', NETWORK, '--cpus', '1', '--memory', '512m',
               '--mount', f'type=bind,src={ROOT},dst=/prototype,readonly',
               '--mount', f'type=bind,src={ARTIFACTS},dst=/artifacts',
               '--entrypoint', 'node', IMAGE, f'/prototype/{script}', *args)

def snapshot():
    stop('seed')
    sql('CREATE EXTENSION IF NOT EXISTS pg_stat_statements', 'medplum')
    sql('VACUUM ANALYZE', 'medplum')
    sql('DROP DATABASE IF EXISTS prototype_seed')
    sql('CREATE DATABASE prototype_seed TEMPLATE medplum')

def restore():
    stop()
    sql('DROP DATABASE medplum WITH (FORCE)')
    sql('CREATE DATABASE medplum TEMPLATE prototype_seed')
    run('docker', 'exec', REDIS, 'redis-cli', 'FLUSHALL')

if __name__ == '__main__':
    action = sys.argv[1]
    if action == 'start':
        stop()
        start(sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else '0.5')
    elif action == 'seed':
        exists = sql("SELECT EXISTS(SELECT 1 FROM pg_database WHERE datname='prototype_seed')") == 't'
        if exists and (ARTIFACTS / 'fixture.json').exists():
            print('Synthetic seed snapshot already exists; leaving it unchanged.', flush=True)
        elif exists or (ARTIFACTS / 'fixture.json').exists():
            raise RuntimeError('Partial fixture state; inspect prototype artifacts before reseeding')
        else:
            print(client('seed.mjs'), flush=True)
            snapshot()
    elif action == 'smoke':
        output = client('smoke.mjs')
        label = sys.argv[2] if len(sys.argv) > 2 else 'smoke'
        (ARTIFACTS / f'{label}-smoke.log').write_text(output)
        print(output, flush=True)
    elif action == 'restore':
        restore()
    elif action == 'stop':
        stop()
        run('docker', 'compose', 'stop')
    else:
        raise ValueError(action)
