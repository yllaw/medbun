// Bun's ESM import of Express skips the CommonJS hook registered by Medplum's OpenTelemetry SDK.
if (process.env.OTLP_TRACE_ENDPOINT || process.env.OTLP_METRICS_ENDPOINT) {
  require('express');
}
