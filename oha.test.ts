import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { ohaMeasurement } from './oha.ts';

const result = {
  summary: { total: 2, successRate: 1, requestsPerSec: 250 },
  statusCodeDistribution: { '200': 500 },
  errorDistribution: {},
  latencyPercentiles: { p50: 0.009, p95: 0.018, p99: 0.025 },
};

test('oha measurements retain only the evidence needed to replay HTTP success and timings', () => {
  const raw = {
    ...result, details: 'private',
    summary: { ...result.summary, extra: 'private' },
    latencyPercentiles: { ...result.latencyPercentiles, extra: 'private' },
  };
  assert.deepEqual(ohaMeasurement('search', 500, raw), {
    kind: 'search', concurrency: 16, requests: 500, successes: 500, failures: 0,
    elapsedMs: 2000, successRps: 250, p50Ms: 9, p95Ms: 18, p99Ms: 25, oha: result,
  });
});

test('oha rejects missing requests, HTTP errors and transport failures without echoing raw errors', () => {
  for (const change of [
    { statusCodeDistribution: undefined },
    { statusCodeDistribution: { '200': 499 } },
    { statusCodeDistribution: { '200': 499, '500': 1 } },
    { statusCodeDistribution: { '200': 500, '302': 1 } },
    { errorDistribution: { 'private request URL': 1 } },
    { errorDistribution: [] },
    { summary: { ...result.summary, successRate: 0.99 } },
  ]) {
    assert.throws(() => ohaMeasurement('patient', 500, { ...result, ...change }),
      error => error instanceof Error && !error.message.includes('private'));
  }
});

test('oha rejects inconsistent throughput and invalid latency', () => {
  for (const count of [0, -1, 0.5, NaN, 499]) assert.throws(() => ohaMeasurement('bot', count, result));
  for (const summary of [{ total: 0 }, { requestsPerSec: 251 }, { total: Infinity }]) {
    assert.throws(() => ohaMeasurement('bot', 500, { ...result, summary: { ...result.summary, ...summary } }));
  }
  for (const timing of [{ p50: -1 }, { p95: NaN }, { p95: '0.01' }, { p95: 0.04 }, { p99: 3 }]) {
    const latencyPercentiles = { ...result.latencyPercentiles, ...timing };
    assert.throws(() => ohaMeasurement('bot', 500, { ...result, latencyPercentiles }));
  }
});
