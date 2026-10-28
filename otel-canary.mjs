import { createRequire } from 'node:module';
const require = createRequire('/usr/src/medplum/packages/server/package.json');
const { trace } = require('@opentelemetry/api');
const span = trace.getTracer('prototype-canary').startSpan('synthetic-manual-canary');
span.end();
const { shutdownOpenTelemetry } = await import('file:///usr/src/medplum/packages/server/dist/otel/instrumentation.js');
await shutdownOpenTelemetry();
console.log(JSON.stringify({ runtime: process.versions.bun ?? process.versions.node, canaryFlushed: true }));
