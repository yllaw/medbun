import assert from 'node:assert/strict';

/** Count only successful, validated responses; percentiles include failures too. */
export function summarize(samples, elapsedMs) {
  const sorted = samples.map((sample) => sample.ms).sort((a, b) => a - b);
  const percentile = (p) => sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)] ?? 0;
  const successes = samples.filter((sample) => sample.ok).length;
  return {
    requests: samples.length, successes, failures: samples.length - successes,
    elapsedMs, successRps: successes * 1000 / elapsedMs,
    p50Ms: percentile(0.5), p95Ms: percentile(0.95), p99Ms: percentile(0.99),
    maxMs: percentile(1),
  };
}

/** Reject fast error responses and partial transactions instead of rewarding them. */
export function validateResponse(status, body, kind, expected = {}) {
  assert.ok(status >= 200 && status < 300, `HTTP ${status}`);
  if (kind === 'patient') {
    assert.equal(body.resourceType, 'Patient');
    assert.equal(body.id, expected.id);
  } else if (kind === 'search') {
    assert.equal(body.resourceType, 'Bundle');
    assert.equal(body.type, 'searchset');
    assert.equal(body.entry?.length, expected.entries);
    let previous = '9999';
    for (const { resource } of body.entry) {
      assert.equal(resource.resourceType, 'Observation');
      assert.equal(resource.subject?.reference, `Patient/${expected.patientId}`);
      assert.ok(resource.effectiveDateTime <= previous);
      previous = resource.effectiveDateTime;
    }
  } else if (kind === 'transaction') {
    assert.equal(body.resourceType, 'Bundle');
    assert.equal(body.type, 'transaction-response');
    assert.equal(body.entry?.length, expected.entries);
    for (const entry of body.entry) assert.match(entry.response?.status ?? '', /^2\d\d\b/);
  } else if (kind === 'bot') {
    assert.deepEqual(body, { ok: true, count: 100, sum: 4950 });
  } else {
    throw new Error(`Unknown validation kind ${kind}`);
  }
}
