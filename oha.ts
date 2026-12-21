import assert from 'node:assert/strict';
import { assertObject, baseUrl, readFixture, request, token, workload } from './api.ts';
import { validateResponse } from './metrics.ts';
import { kinds, type Kind } from './summarize.ts';

export type OhaTrial = {image: string; position: number; smoke: boolean};
export const smokeBatch = {warm: 16, measure: 64};
const concurrency = 16;

function positive(value: unknown) {
  assert.ok(typeof value === 'number' && Number.isFinite(value) && value > 0, 'Invalid oha timing');
  return value;
}

export function ohaMeasurement(kind: Kind, count: number, raw: unknown) {
  assert.ok(kinds.includes(kind) && Number.isSafeInteger(count) && count > 0, 'Invalid oha batch');
  assertObject(raw);
  assertObject(raw.summary);
  assertObject(raw.latencyPercentiles);
  const statusCodeDistribution = { '200': count };
  assert.ok(Bun.deepEquals(raw.statusCodeDistribution, statusCodeDistribution, true), 'Expected HTTP 200 for every request');
  assert.ok(raw.summary.successRate === 1 && Bun.deepEquals(raw.errorDistribution, {}, true), 'oha reported request errors');

  const total = positive(raw.summary.total);
  const requestsPerSec = positive(raw.summary.requestsPerSec);
  const p50 = positive(raw.latencyPercentiles.p50);
  const p95 = positive(raw.latencyPercentiles.p95);
  const p99 = positive(raw.latencyPercentiles.p99);
  assert.ok(p50 <= p95 && p95 <= p99 && p99 <= total && Number.isFinite(total * 1000), 'Inconsistent oha latency');
  assert.ok(Math.abs(total * requestsPerSec - count) < 1e-9 * count, 'Inconsistent oha throughput');

  const elapsedMs = total * 1000;
  return {
    kind, concurrency, requests: count, successes: count, failures: 0,
    elapsedMs, successRps: count * 1000 / elapsedMs, p50Ms: p50 * 1000, p95Ms: p95 * 1000, p99Ms: p99 * 1000,
    oha: {
      summary: { total, successRate: 1, requestsPerSec }, latencyPercentiles: { p50, p95, p99 },
      statusCodeDistribution, errorDistribution: {},
    },
  };
}

async function runOha(kind: Kind, count: number) {
  const fixture = await readFixture();
  const access = await token(fixture.clientId);
  const spec = workload(kind, fixture.patientIds[0], fixture.botId);
  const probe = await request(access, spec.path, { body: spec.body, headers: { 'accept-encoding': 'identity' } });
  validateResponse(probe.status, probe.body, spec);

  return Bun.spawnSync([
    '/prototype/artifacts/oha', '-n', String(count), '-c', String(concurrency), '--no-tui', '--output-format', 'json',
    '-H', 'Accept-Encoding: identity', '-H', 'Authorization: Bearer ' + access,
    '-H', 'Content-Type: application/fhir+json', '-H', 'x-medplum: extended',
    ...(spec.body ? ['-m', 'POST', '-d', JSON.stringify(spec.body)] : []), baseUrl + spec.path,
  ], { timeout: 180_000, stderr: 'ignore' });
}

if (import.meta.main) {
  const [name, size] = Bun.argv.slice(2);
  const kind = kinds.find(k => k === name);
  const count = Number(size);
  assert.ok(kind && Number.isSafeInteger(count) && count > 0, 'Expected a workload and positive request count');
  const child = await runOha(kind, count).catch(() => {
    throw new Error('Failed FHIR probe or oha launch for ' + kind);
  });
  if (!child.success) throw new Error('oha failed for ' + kind + ' with ' + (child.signalCode ?? child.exitCode));
  let raw: unknown;
  try {
    raw = JSON.parse(child.stdout.toString());
  } catch {
    throw new Error('Invalid oha JSON for ' + kind);
  }
  const { user, system } = child.resourceUsage.cpuTime;
  const batch = ohaMeasurement(kind, count, raw);
  console.log(JSON.stringify({ ...batch, clientCpu: { user: Number(user), system: Number(system) } }));
}
