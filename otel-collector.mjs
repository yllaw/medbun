// Tiny local OTLP receiver: records span names/scopes, never forwards anything.
import { createServer } from 'node:http';
import { renameSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

function fields(bytes) {
  let offset = 0;
  function varint() {
    let value = 0;
    let multiplier = 1;
    while (offset < bytes.length) {
      const byte = bytes[offset++];
      value += (byte & 127) * multiplier;
      if (!(byte & 128)) return value;
      multiplier *= 128;
    }
    throw new Error('Truncated protobuf');
  }
  const result = [];
  while (offset < bytes.length) {
    const tag = varint();
    const number = Math.floor(tag / 8);
    const wire = tag % 8;
    if (wire === 2) {
      const length = varint();
      if (offset + length > bytes.length) throw new Error('Invalid protobuf length');
      result.push([number, bytes.subarray(offset, offset + length)]);
      offset += length;
    } else if (wire === 0) varint();
    else if (wire === 1) offset += 8;
    else if (wire === 5) offset += 4;
    else throw new Error(`Unsupported protobuf wire type ${wire}`);
  }
  return result;
}
function messages(bytes, number) {
  return fields(bytes).filter(([n]) => n === number).map(([, value]) => value);
}

const result = { traceRequests: 0, metricRequests: 0, bytes: 0, scopes: {}, spans: {}, metrics: {}, probe: [], decodeErrors: [] };
const filename = `/artifacts/${process.argv[2]}-telemetry.json`;
function save() {
  writeFileSync(filename + '.tmp', JSON.stringify(result, null, 2));
  renameSync(filename + '.tmp', filename);
}
createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/traceparent') {
    res.end(req.headers.traceparent ?? '');
    return;
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  let body = Buffer.concat(chunks);
  try {
    if (req.headers['content-encoding'] === 'gzip') body = gunzipSync(body);
    result.bytes += body.length;
    if (req.url === '/v1/traces') {
      result.traceRequests++;
      for (const [, resource] of fields(body).filter(([n]) => n === 1)) {
        for (const [, scope] of fields(resource).filter(([n]) => n === 2)) {
          const scopeFields = fields(scope);
          const definition = scopeFields.find(([n]) => n === 1)?.[1];
          const name = definition && fields(definition).find(([n]) => n === 1)?.[1].toString();
          const spans = scopeFields.filter(([n]) => n === 2);
          result.scopes[name ?? '(unnamed)'] = (result.scopes[name ?? '(unnamed)'] ?? 0) + spans.length;
          for (const [, span] of spans) {
            const parts = new Map(fields(span));
            const spanName = parts.get(5)?.toString() ?? '(unnamed)';
            result.spans[spanName] = (result.spans[spanName] ?? 0) + 1;
            if (parts.get(1)?.toString('hex') === process.env.PROBE_TRACE_ID && process.env.PROBE_TRACE_ID) {
              result.probe.push({ scope: name, name: spanName, id: parts.get(2).toString('hex'), parent: parts.get(4)?.toString('hex') });
            }
          }
        }
      }
    } else if (req.url === '/v1/metrics') {
      result.metricRequests++;
      for (const resource of messages(body, 1)) {
        for (const scope of messages(resource, 2)) {
          for (const metric of messages(scope, 2)) {
            const parts = new Map(fields(metric));
            const name = parts.get(1).toString();
            const data = [5, 7, 9, 10, 11].find(n => parts.has(n));
            if (data) result.metrics[name] = (result.metrics[name] ?? 0) + messages(parts.get(data), 1).length;
          }
        }
      }
    }
  } catch (error) { result.decodeErrors.push(error.message); }
  save();
  res.writeHead(200, { 'content-type': 'application/x-protobuf' });
  res.end();
}).listen(4318, '0.0.0.0', save);
