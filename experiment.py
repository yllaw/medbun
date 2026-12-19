#!/usr/bin/env python3
"""Balanced paired runs with fixed work, restored fixtures and raw Docker metrics."""
import http.client
from functools import cache
import json
import os
from pathlib import Path
import socket
import sys
import time
from prototype import ROOT, ARTIFACTS, SERVER, PG, REDIS, run, sql, start, stop, restore, client

class DockerConnection(http.client.HTTPConnection):
    def connect(self):
        endpoint = run('docker', 'context', 'inspect', '--format', '{{.Endpoints.docker.Host}}')
        if not endpoint.startswith('unix://'):
            raise ValueError('This local experiment requires a Unix Docker socket')
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(20)
        self.sock.connect(endpoint[7:])

@cache
def docker_api_version():
    return run('docker', 'version', '--format', '{{.Server.APIVersion}}')

def stats(name):
    assert name in (SERVER, PG, REDIS)
    connection = DockerConnection('localhost')
    connection.request('GET', f'/v{docker_api_version()}/containers/{name}/stats?stream=false&one-shot=true')
    response = connection.getresponse()
    assert response.status == 200
    data = json.loads(response.read())
    connection.close()
    return data

def database_stats():
    return json.loads(sql("SELECT json_build_object('calls',coalesce(sum(calls),0),'execMs',coalesce(sum(total_exec_time),0),'rows',coalesce(sum(rows),0),'sharedHits',coalesce(sum(shared_blks_hit),0),'sharedReads',coalesce(sum(shared_blks_read),0),'tempReads',coalesce(sum(temp_blks_read),0),'tempWrites',coalesce(sum(temp_blks_written),0)) FROM pg_stat_statements", 'medplum'))

def trial(runtime, label, profile=False, counts=None):
    restore()
    readiness = start(runtime, profile=profile)
    warm_counts = {'patient': 2000, 'search': 500, 'transaction': 200, 'bot': 200}
    # Reads precede writes so every measured search sees the same 20 observations.
    counts = counts or {'patient': 5000, 'search': 1500, 'transaction': 500, 'bot': 500}
    workloads = []
    for kind, count in counts.items():
        client('bench.mjs', kind, str(warm_counts[kind]), '16', f'{label}-warm')
        sql('SELECT pg_stat_statements_reset()', 'medplum')
        before = {name: stats(name) for name in (SERVER, PG, REDIS)}
        host_before = os.getloadavg()
        output = client('bench.mjs', kind, str(count), '16', label)
        after = {name: stats(name) for name in (SERVER, PG, REDIS)}
        db = database_stats()
        result = json.loads(output)
        result['resources'] = {'before': before, 'after': after, 'database': db,
                               'hostLoadBefore': host_before, 'hostLoadAfter': os.getloadavg()}
        workloads.append(result)
        print(json.dumps({k: result[k] for k in ('label', 'kind', 'successRps', 'p50Ms', 'p95Ms', 'failures')}), flush=True)
        (ARTIFACTS / f'{label}-resources.json').write_text(json.dumps({'readiness': readiness, 'workloads': workloads}, indent=2))
    stop(label)
    return workloads

if __name__ == '__main__':
    mode = sys.argv[1]
    if mode == 'pilot':
        for runtime in ('node', 'bun'):
            trial(runtime, f'pilot-{runtime}', counts={'patient': 1500, 'search': 500, 'transaction': 150, 'bot': 100})
    elif mode == 'measure':
        for pair in range(1, 6):
            order = ('node', 'bun') if pair % 2 else ('bun', 'node')
            for runtime in order:
                trial(runtime, f'run{pair}-{runtime}')
    elif mode == 'profile':
        for runtime in ('node', 'bun'):
            trial(runtime, f'profile-{runtime}', profile=True, counts={'patient': 1500, 'search': 500, 'transaction': 150})
    else:
        raise ValueError(mode)
