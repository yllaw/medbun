import assert from 'node:assert/strict';
import { get } from 'node:http';
import { createRequire } from 'node:module';
const require = createRequire('/usr/src/medplum/packages/server/package.json');
const { trace } = require('@opentelemetry/api');
await trace.getTracer('prototype-canary').startActiveSpan('synthetic-manual-canary', async span => {
  try {
    const header = await new Promise((resolve, reject) => {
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
const { shutdownOpenTelemetry } = await import('file:///usr/src/medplum/packages/server/dist/otel/instrumentation.js');
await shutdownOpenTelemetry();
console.log(JSON.stringify({ runtime: process.versions.bun ?? process.versions.node, canaryFlushed: true }));
