import { renameSync, writeFileSync } from 'node:fs';

export type TelemetryReport = {
  traceRequests: number;
  metricRequests: number;
  bytes: number;
  scopes: Record<string, number>;
  spans: Record<string, number>;
  metrics: Record<string, number>;
  probe: { scope: string; name: string; id: string; parent?: string; rowCount?: boolean }[];
  decodeErrors: string[];
};

function fields(bytes: Buffer) {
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
  const result: [number, Buffer][] = [];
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
function messages(bytes: Buffer, number: number) {
  return fields(bytes).filter(([n]) => n === number).map(([, value]) => value);
}

const result: TelemetryReport = {
  traceRequests: 0, metricRequests: 0, bytes: 0,
  scopes: {}, spans: {}, metrics: {}, probe: [], decodeErrors: [],
};
const filename = `/artifacts/${Bun.argv[2]}-telemetry.json`;
function save() {
  writeFileSync(filename + '.tmp', JSON.stringify(result, null, 2));
  renameSync(filename + '.tmp', filename);
}

function traces(scope: Buffer) {
  const scopeFields = fields(scope);
  const definition = scopeFields.find(([n]) => n === 1)?.[1];
  const name = (definition && messages(definition, 1)[0]?.toString()) ?? '(unnamed)';
  const spans = scopeFields.filter(([n]) => n === 2);
  result.scopes[name] = (result.scopes[name] ?? 0) + spans.length;
  for (const [, span] of spans) {
    const parts = new Map(fields(span));
    const spanName = parts.get(5)?.toString() ?? '(unnamed)';
    result.spans[spanName] = (result.spans[spanName] ?? 0) + 1;
    if (process.env.PROBE_TRACE_ID && parts.get(1)?.toString('hex') === process.env.PROBE_TRACE_ID) {
      const id = parts.get(2)?.toString('hex');
      if (!id) throw new Error('Missing probe span ID');
      const rowCount = messages(span, 9).some(attr => messages(attr, 1)[0]?.toString() === 'medplum.db.rowCount');
      result.probe.push({ scope: name, name: spanName, id, parent: parts.get(4)?.toString('hex'), rowCount });
    }
  }
}

function metrics(scope: Buffer) {
  for (const metric of messages(scope, 2)) {
    const parts = new Map(fields(metric));
    const name = parts.get(1)?.toString();
    if (!name) throw new Error('Missing metric name');
    const data = parts.get(5) ?? parts.get(7) ?? parts.get(9) ?? parts.get(10) ?? parts.get(11);
    if (data) result.metrics[name] = (result.metrics[name] ?? 0) + messages(data, 1).length;
  }
}

const server = Bun.serve({
  hostname: '0.0.0.0',
  port: 4318,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (req.method === 'GET' && path === '/traceparent') {
      return new Response(req.headers.get('traceparent') ?? '');
    }
    try {
      const raw = await req.bytes();
      const body = Buffer.from(req.headers.get('content-encoding') === 'gzip' ? Bun.gunzipSync(raw) : raw);
      result.bytes += body.length;
      if (path === '/v1/traces' || path === '/v1/metrics') {
        const tracing = path === '/v1/traces';
        if (tracing) result.traceRequests++;
        else result.metricRequests++;
        for (const resource of messages(body, 1)) {
          for (const scope of messages(resource, 2)) {
            if (tracing) traces(scope);
            else metrics(scope);
          }
        }
      }
    } catch (error) {
      result.decodeErrors.push(error instanceof Error ? error.message : String(error));
    }
    save();
    return new Response(null, { headers: { 'content-type': 'application/x-protobuf' } });
  },
});
save();
process.once('SIGTERM', async () => {
  await server.stop();
  save();
});
