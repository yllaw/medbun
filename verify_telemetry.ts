import type { TelemetryReport } from './otel-collector.ts';

export const PREFIX = '@opentelemetry/instrumentation-';
export const METRICS = ['http.server.request.duration', 'medplum.fhir.interaction.search',
  'medplum.fhir.interaction.read', 'medplum.bot.execute.time'];

type Report = Pick<TelemetryReport, 'traceRequests' | 'metricRequests' | 'metrics' | 'decodeErrors' | 'probe'>;

export function verify(report: Report, parent: string, state: {ExitCode: number; OOMKilled: boolean}) {
  if (state.ExitCode !== 0 || state.OOMKilled) throw new Error('Server did not shut down cleanly');
  if (report.decodeErrors.length || !report.traceRequests || !report.metricRequests) {
    throw new Error('Expected decodable trace and metric exports');
  }
  for (const name of METRICS) {
    if (!(report.metrics[name] > 0)) throw new Error(`No data points for ${name}`);
  }
  const spans = report.probe;
  const ids = new Set(spans.map(span => span.id));
  if (ids.size !== spans.length || ids.has(parent) || ids.has('')) throw new Error('Empty or duplicate span ID in probe');
  const roots = spans.filter(span => span.parent === parent);
  if (roots.length !== 1 || roots[0].scope !== PREFIX + 'http' || roots[0].name !== 'GET /fhir/R4/{*splat}') {
    throw new Error('Expected one named FHIR HTTP span under the supplied traceparent');
  }
  const root = roots[0];
  const connected = new Set([root.id]);
  for (let size = 0; size !== connected.size;) {
    size = connected.size;
    for (const span of spans) {
      if (span.parent && connected.has(span.parent)) connected.add(span.id);
    }
  }
  if (connected.size !== ids.size) throw new Error('Disconnected spans in the FHIR trace');
  const express = new Set(spans.filter(s => s.parent === root.id && s.scope === PREFIX + 'express').map(s => s.id));
  if (!express.size) throw new Error('Missing Express middleware spans under HTTP');
  const nested = spans.filter(s => s.parent && express.has(s.parent));
  if (!nested.some(s => s.scope === PREFIX + 'pg' && s.name.startsWith('pg.query') && s.rowCount)) {
    throw new Error('Missing PostgreSQL query with row count under Express middleware');
  }
  if (!nested.some(s => s.scope === PREFIX + 'ioredis')) throw new Error('Missing Redis operation under Express middleware');
}
