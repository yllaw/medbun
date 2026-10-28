// Tiny local OTLP receiver: records span names/scopes, never forwards anything.
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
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
const result = { traceRequests: 0, metricRequests: 0, bytes: 0, scopes: {}, spans: {}, decodeErrors: [] };
const filename = `/artifacts/${process.argv[2]}-telemetry.json`;
function save() { writeFileSync(filename, JSON.stringify(result, null, 2)); }
createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  let body = Buffer.concat(chunks);
  if (req.headers['content-encoding'] === 'gzip') body = gunzipSync(body);
  result.bytes += body.length;
  try {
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
            const spanName = fields(span).find(([n]) => n === 5)?.[1].toString() ?? '(unnamed)';
            result.spans[spanName] = (result.spans[spanName] ?? 0) + 1;
          }
        }
      }
    } else if (req.url === '/v1/metrics') result.metricRequests++;
  } catch (error) { result.decodeErrors.push(error.message); }
  save();
  res.writeHead(200, { 'content-type': 'application/x-protobuf' });
  res.end();
}).listen(4318, '0.0.0.0', save);
