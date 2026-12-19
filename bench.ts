import assert from 'node:assert/strict';
import { readFixture, request, token, workload } from './api.ts';
import { summarize, validateResponse, type Sample } from './metrics.ts';

const [kind = 'patient', countArg = '3000', concurrencyArg = '16', label = 'pilot'] = Bun.argv.slice(2);
const count = Number(countArg);
const concurrency = Number(concurrencyArg);
assert.ok(Number.isSafeInteger(count) && count > 0);
assert.ok(Number.isSafeInteger(concurrency) && concurrency > 0);
const fixture = await readFixture();
const accessToken = await token(fixture.clientId);
const samples: Sample[] = [];
const errors: { index: number; message: string }[] = [];
let next = 0;
let bytes = 0;

const started = performance.now();
const cpuStart = process.cpuUsage();
async function worker() {
  while (next < count) {
    const index = next++;
    const patientId = fixture.patientIds[index % fixture.patientIds.length];
    const spec = workload(kind, patientId, fixture.botId);
    const before = performance.now();
    let valid = false;
    try {
      const response = await request(accessToken, spec.path, { body: spec.body });
      validateResponse(response.status, response.body, spec);
      bytes += Buffer.byteLength(JSON.stringify(response.body));
      valid = true;
    } catch (error) {
      if (errors.length < 10) errors.push({ index, message: error instanceof Error ? error.message : String(error) });
    }
    samples.push({ ms: performance.now() - before, ok: valid });
  }
}
await Promise.all(Array.from({ length: concurrency }, worker));
const elapsedMs = performance.now() - started;
const result = {
  label, kind, concurrency, ...summarize(samples, elapsedMs), responseBytes: bytes,
  clientCpu: process.cpuUsage(cpuStart), clientMaxRssKiB: process.resourceUsage().maxRSS, errors,
};
await Bun.write(`/artifacts/${label}-${kind}.json`, JSON.stringify({ ...result, samples }, null, 2));
console.log(JSON.stringify(result));
if (result.failures) process.exitCode = 1;
