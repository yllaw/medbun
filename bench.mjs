import { readFileSync, writeFileSync } from 'node:fs';
import { token, request, observation } from './api.mjs';
import { summarize, validateResponse } from './metrics.mjs';

const fixture = JSON.parse(readFileSync('/artifacts/fixture.json', 'utf8'));
const accessToken = await token(fixture.clientId);
const [kind = 'patient', countArg = '3000', concurrencyArg = '16', label = 'pilot'] = process.argv.slice(2);
const count = Number(countArg);
const concurrency = Number(concurrencyArg);
const samples = [];
const errors = [];
let next = 0;
let bytes = 0;

function buildRequest(index) {
  const patientId = fixture.patientIds[index % fixture.patientIds.length];
  if (kind === 'patient') return { path: `/fhir/R4/Patient/${patientId}`, expected: { id: patientId } };
  if (kind === 'search') return { path: `/fhir/R4/Observation?subject=Patient/${patientId}&_sort=-date&_count=20`, expected: { patientId, entries: 20 } };
  if (kind === 'transaction') return { path: '/fhir/R4', options: { body: { resourceType: 'Bundle', type: 'transaction', entry: Array.from({ length: 3 }, (_, i) => ({ request: { method: 'POST', url: 'Observation' }, resource: observation(patientId, i) })) } }, expected: { entries: 3 } };
  if (kind === 'bot') return { path: `/fhir/R4/Bot/${fixture.botId}/$execute`, options: { body: {} }, expected: {} };
  throw new Error(`Unknown workload ${kind}`);
}

const started = performance.now();
const cpuStart = process.cpuUsage();
async function worker() {
  while (next < count) {
    const index = next++;
    const spec = buildRequest(index);
    const before = performance.now();
    let valid = false;
    try {
      const response = await request(accessToken, spec.path, spec.options);
      validateResponse(response.status, response.body, kind, spec.expected);
      bytes += Buffer.byteLength(JSON.stringify(response.body));
      valid = true;
    } catch (error) {
      if (errors.length < 10) errors.push({ index, message: error.message });
    }
    samples.push({ ms: performance.now() - before, ok: valid });
  }
}
await Promise.all(Array.from({ length: concurrency }, worker));
const elapsedMs = performance.now() - started;
const result = { label, kind, concurrency, ...summarize(samples, elapsedMs), responseBytes: bytes, clientCpu: process.cpuUsage(cpuStart), clientMaxRssKiB: process.resourceUsage().maxRSS, errors };
writeFileSync(`/artifacts/${label}-${kind}.json`, JSON.stringify({ ...result, samples }, null, 2));
console.log(JSON.stringify(result));
if (result.failures) process.exitCode = 1;
