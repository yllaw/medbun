// Bun's ESM import of Express skips the CommonJS hook registered by Medplum's OpenTelemetry SDK.
if (process.env.OTLP_TRACE_ENDPOINT || process.env.OTLP_METRICS_ENDPOINT) {
  require('express');
  // Named HTTP imports otherwise retain the uninstrumented built-in functions.
  require('node:module').syncBuiltinESMExports();
}
