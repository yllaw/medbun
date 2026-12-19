import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { observation } from './api.ts';
import { parseOptions, runSoak } from './soak.ts';

const fixture = { patientIds: ['reader', 'writer'], botId: 'bot' };

type Intercept = (path: string, time: number, clock: { wait(ms: number): void }) =>
  { status: number; body: unknown } | void;

function simulatedRun(seconds: number, intercept?: Intercept) {
  let time = 0;
  const clock = { now: () => time, wait: (ms: number) => { time += ms; } };
  const saved = new Map<string, ReturnType<typeof observation> & { id: string }>();
  return runSoak({ runtime: 'bun', seconds, concurrency: 1 }, fixture, async (path, options) => {
    const override = intercept?.(path, time, clock);
    if (override) return override;
    let body: unknown;
    if (path.includes('/Patient/')) {
      body = { resourceType: 'Patient', id: path.split('/').at(-1) };
    } else if (path.includes('/Observation?')) {
      const entry = Array.from({ length: 20 }, (_, i) => ({ resource: observation('reader', 19 - i) }));
      body = { resourceType: 'Bundle', type: 'searchset', entry };
    } else if (path.includes('/Bot/')) {
      body = { ok: true, count: 100, sum: 4950 };
    } else if (path === '/fhir/R4') {
      assert.ok(options?.body?.entry);
      const entry = options.body.entry.map(({ resource }) => {
        assert.equal(resource.subject.reference, 'Patient/writer');
        const id = String(saved.size + 1);
        saved.set(id, { ...resource, id });
        return { resource: { id }, response: { status: '201 Created' } };
      });
      body = { resourceType: 'Bundle', type: 'transaction-response', entry };
    } else {
      body = saved.get(path.slice(path.lastIndexOf('/') + 1));
    }
    return { status: 200, body };
  }, clock);
}

test('only accepts a runtime label, bounded duration, and bounded client count', () => {
  assert.deepEqual(parseOptions(['node']), { runtime: 'node', seconds: 600, concurrency: 4 });
  assert.deepEqual(parseOptions(['bun', '15', '1']), { runtime: 'bun', seconds: 15, concurrency: 1 });
  for (const args of [[], ['other'], ['bun', '0'], ['bun', '3601'], ['node', '3', '1.5'], ['bun', '5', '17']]) {
    assert.throws(() => parseOptions(args));
  }
});

test('each cycle reads, searches, executes Bots, writes, then verifies the last transaction outside timing', async () => {
  const report = await simulatedRun(64);
  assert.equal(report.passed, true);
  assert.equal(report.persisted, 3);
  assert.equal(report.successRps, 5);
  assert.equal(report.byKind.patient.requests, 12 * 16);
  assert.equal(report.byKind.search.requests, 5 * 16);
  assert.equal(report.byKind.bot.requests, 2 * 16);
  assert.equal(report.byKind.transaction.requests, 16);
  assert.deepEqual(report.minutes.map(m => [m.elapsedMs, m.requests]), [[60000, 300], [4000, 20]]);
  assert.ok(!JSON.stringify(report).includes('samples'));
});

test('slow responses lower throughput without a catch-up burst', async () => {
  const starts: number[] = [];
  const report = await simulatedRun(5, (path, time, clock) => {
    if (time < 5000) starts.push(time);
    if (!time) clock.wait(700);
  });
  assert.equal(report.passed, true);
  assert.deepEqual(starts.slice(0, 4), [0, 700, 900, 1100]);
  assert.equal(report.maxMs, 700);
  assert.ok(report.successRps < 5);
});

test('HTTP errors, timeouts and invalid responses fail the run without recording payloads', async () => {
  const report = await simulatedRun(5, (path, time) => {
    if (time === 0) return { status: 503, body: 'sensitive' };
    if (time === 200) throw new DOMException('sensitive', 'TimeoutError');
    if (time === 400) return { status: 200, body: { resourceType: 'Patient', id: 'sensitive' } };
  });
  assert.equal(report.passed, false);
  assert.equal(report.failures, 3);
  assert.deepEqual(report.errors, { 'HTTP 503': 1, timeout: 1, validation: 1 });
  assert.ok(!JSON.stringify(report).includes('sensitive'));
});

test('incomplete coverage and missing persisted rows cannot pass', async () => {
  assert.equal((await simulatedRun(1)).passed, false);
  const report = await simulatedRun(4, path => path.endsWith('/Observation/2') ? { status: 404, body: null } : undefined);
  assert.equal(report.failures, 0);
  assert.equal(report.passed, false);
  assert.equal(report.errors.readback, 1);
  assert.equal(report.persisted, 2);
});
