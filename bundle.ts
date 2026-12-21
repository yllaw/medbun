import { ServerResponse } from 'node:http';
import { brotliWrite } from './brotli.ts';

ServerResponse.prototype.write = brotliWrite(ServerResponse.prototype.write);

// Bundled imports bypass OpenTelemetry's require hooks. Apply its stock patches
// to the same module instances the server will use, before loading the server.
// The upstream SDK owns export, propagation and the response hooks.
type Patch = {name: string; patch?: (target: unknown, version: string) => unknown};
type Instrumentation = {getModuleDefinitions(): Patch[]};

function instrument(instance: Instrumentation, name: string, target: unknown, version: string) {
  const definition = instance.getModuleDefinitions().find(d => d.name === name);
  if (!definition?.patch) throw new Error('Missing OpenTelemetry patch for ' + name);
  definition.patch(target, version);
}

if (process.env.OTLP_TRACE_ENDPOINT || process.env.OTLP_METRICS_ENDPOINT) {
  const { pgResponseHook, httpResponseHook } = require('./packages/server/dist/otel/instrumentation.js');
  const { HttpInstrumentation } = require('@opentelemetry/instrumentation-http');
  const http = new HttpInstrumentation({ enabled: false, applyCustomAttributesOnSpan: httpResponseHook,
    ignoreIncomingRequestHook: (req: {url?: string}) => req.url === "/healthcheck", requireParentforOutgoingSpans: true });
  instrument(http, 'http', require('http'), process.versions.node);
  instrument(http, 'https', require('https'), process.versions.node);
  const { PgInstrumentation } = require('@opentelemetry/instrumentation-pg');
  const { ExpressInstrumentation, ExpressLayerType } = require('@opentelemetry/instrumentation-express');
  const { IORedisInstrumentation } = require('@opentelemetry/instrumentation-ioredis');
  const pg = new PgInstrumentation({ enabled: false, requireParentSpan: true, responseHook: pgResponseHook });
  instrument(pg, 'pg', require('pg'), require('pg/package.json').version);
  instrument(pg, 'pg-pool', require('pg-pool'), require('pg-pool/package.json').version);
  instrument(new IORedisInstrumentation({ enabled: false }), 'ioredis', require('ioredis'), require('ioredis/package.json').version);
  const express = new ExpressInstrumentation({
    enabled: false,
    ignoreLayers: ['expressInit', 'query', 'urlencodedParser', 'textParser', 'setupResponseInterceptors',
      'standardHeaders', 'corsMiddleware', 'compression'].map(name => 'middleware - ' + name),
    ignoreLayersType: [ExpressLayerType.ROUTER],
  });
  instrument(express, 'express', require('express'), require('express/package.json').version);
  require('node:module').syncBuiltinESMExports();
}
require('./packages/server/dist/index.js').runFromCli(process.argv).catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
export {};
