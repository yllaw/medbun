"""Validate the sampled FHIR search and actual OTLP points captured by the local receiver."""
PREFIX = '@opentelemetry/instrumentation-'
METRICS = ('http.server.request.duration', 'medplum.fhir.interaction.search',
           'medplum.fhir.interaction.read', 'medplum.bot.execute.time')


def verify(report, parent, state):
    if state['ExitCode'] != 0 or state['OOMKilled']:
        raise ValueError('Server did not shut down cleanly')
    if report['decodeErrors'] or not report['traceRequests'] or not report['metricRequests']:
        raise ValueError('Expected decodable trace and metric exports')
    for name in METRICS:
        if report['metrics'].get(name, 0) <= 0:
            raise ValueError(f'No data points for {name}')

    spans = report['probe']
    ids = {span['id'] for span in spans}
    if len(ids) != len(spans) or parent in ids or '' in ids:
        raise ValueError('Empty or duplicate span ID in probe')
    roots = [span for span in spans if span.get('parent') == parent]
    if len(roots) != 1 or roots[0]['scope'] != PREFIX + 'http' or roots[0]['name'] != 'GET /fhir/R4/{*splat}':
        raise ValueError('Expected one named FHIR HTTP span under the supplied traceparent')
    root = roots[0]
    connected = {root['id']}
    while True:
        children = {span['id'] for span in spans if span.get('parent') in connected}
        if children <= connected:
            break
        connected.update(children)
    if connected != ids:
        raise ValueError('Disconnected spans in the FHIR trace')
    express = {span['id'] for span in spans
               if span.get('parent') == root['id'] and span['scope'] == PREFIX + 'express'}
    if not express:
        raise ValueError('Missing Express middleware spans under HTTP')
    nested = [span for span in spans if span.get('parent') in express]
    if not any(span['scope'] == PREFIX + 'pg' and span['name'].startswith('pg.query') for span in nested):
        raise ValueError('Missing PostgreSQL query under Express middleware')
    if not any(span['scope'] == PREFIX + 'ioredis' for span in nested):
        raise ValueError('Missing Redis operation under Express middleware')
