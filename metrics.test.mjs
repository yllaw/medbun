import assert from 'node:assert/strict';
import test from 'node:test';
import { summarize, validateResponse } from './metrics.mjs';

test('summaries count errors and only count validated successes as throughput', () => {
  const result = summarize([{ ms: 10, ok: true }, { ms: 20, ok: true }, { ms: 1, ok: false }], 1000);
  assert.equal(result.requests, 3);
  assert.equal(result.successes, 2);
  assert.equal(result.failures, 1);
  assert.equal(result.successRps, 2);
  assert.equal(result.p95Ms, 20);
});
test('wrong resources and error statuses cannot become successful samples', () => {
  assert.throws(() => validateResponse(200, { resourceType: 'OperationOutcome' }, 'patient', { id: 'p' }));
  assert.throws(() => validateResponse(500, { resourceType: 'Patient', id: 'p' }, 'patient', { id: 'p' }));
  assert.throws(() => validateResponse(200, { resourceType: 'Patient', id: 'wrong' }, 'patient', { id: 'p' }));
  validateResponse(200, { resourceType: 'Patient', id: 'p' }, 'patient', { id: 'p' });
});
test('each transaction entry must succeed', () => {
  const bundle = { resourceType: 'Bundle', type: 'transaction-response', entry: [{ response: { status: '201 Created' } }, { response: { status: '400 Bad Request' } }] };
  assert.throws(() => validateResponse(200, bundle, 'transaction', { entries: 2 }));
});
