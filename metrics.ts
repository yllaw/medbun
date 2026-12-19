import assert from 'node:assert/strict';
import { assertObject, entries } from './api.ts';

export type Sample = { ms: number; ok: boolean };

export function summarize(samples: Sample[], elapsedMs: number) {
  const sorted = samples.map((sample) => sample.ms).sort((a, b) => a - b);
  const percentile = (p: number) => sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)] ?? 0;
  const successes = samples.filter((sample) => sample.ok).length;
  return {
    requests: samples.length, successes, failures: samples.length - successes,
    elapsedMs, successRps: successes * 1000 / elapsedMs,
    p50Ms: percentile(0.5), p95Ms: percentile(0.95), p99Ms: percentile(0.99),
    maxMs: percentile(1),
  };
}

type Expected =
  | { kind: 'patient'; id: string }
  | { kind: 'search'; patientId: string; entries: number }
  | { kind: 'transaction'; entries: number }
  | { kind: 'bot' };

export function validateResponse(status: number, body: unknown, expected: Expected) {
  assert.ok(status >= 200 && status < 300, `HTTP ${status}`);
  assertObject(body);
  switch (expected.kind) {
    case 'patient':
      assert.equal(body.resourceType, 'Patient');
      assert.equal(body.id, expected.id);
      break;
    case 'bot':
      assert.deepEqual(body, { ok: true, count: 100, sum: 4950 });
      break;
    case 'search': {
      assert.equal(body.resourceType, 'Bundle');
      assert.equal(body.type, 'searchset');
      const matches = entries(body);
      assert.equal(matches.length, expected.entries);
      let previous = '9999';
      for (const entry of matches) {
        assertObject(entry);
        const { resource } = entry;
        assertObject(resource);
        assert.equal(resource.resourceType, 'Observation');
        assertObject(resource.subject);
        assert.equal(resource.subject.reference, `Patient/${expected.patientId}`);
        assert.ok(typeof resource.effectiveDateTime === 'string' && resource.effectiveDateTime <= previous);
        previous = resource.effectiveDateTime;
      }
      break;
    }
    case 'transaction': {
      assert.equal(body.resourceType, 'Bundle');
      assert.equal(body.type, 'transaction-response');
      const writes = entries(body);
      assert.equal(writes.length, expected.entries);
      for (const entry of writes) {
        assertObject(entry);
        assertObject(entry.response);
        assert.ok(typeof entry.response.status === 'string');
        assert.match(entry.response.status, /^2\d\d\b/);
      }
      break;
    }
  }
}
