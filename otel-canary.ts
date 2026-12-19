import assert from 'node:assert/strict';
import { get } from 'node:http';
import { createRequire } from 'node:module';

type Span = { spanContext(): { traceId: string; spanId: string }; end(): void };

const serverRequire = createRequire('/usr/src/medplum/packages/server/package.json');
const { trace } = serverRequire('@opentelemetry/api');
await trace.getTracer('prototype-canary').startActiveSpan('synthetic-manual-canary', async (span: Span) => {
  try {
    const header = await new Promise<string>((resolve, reject) => {
      get('http://collector:4318/traceparent', { signal: AbortSignal.timeout(10000) }, res => {
        let value = '';
        res.on('data', chunk => { value += chunk; });
        res.on('end', () => resolve(value));
        res.on('error', reject);
      }).on('error', reject);
    });
    const { traceId, spanId } = span.spanContext();
    assert.match(header, /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    assert.equal(header.split('-')[1], traceId);
    assert.notEqual(header.split('-')[2], spanId);
  } finally {
    span.end();
  }
});
const instrumentation = 'file:///usr/src/medplum/packages/server/dist/otel/instrumentation.js';
const { shutdownOpenTelemetry } = await import(instrumentation);
await shutdownOpenTelemetry();
console.log(JSON.stringify({ runtime: process.versions.bun ?? process.versions.node, canaryFlushed: true }));
