import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { observation, request, token } from './api.mjs';
import { summarize, validateResponse } from './metrics.mjs';

const mix = [
  'patient', 'search', 'patient', 'bot', 'patient',
  'search', 'patient', 'patient', 'transaction', 'patient',
  'search', 'patient', 'patient', 'search', 'patient',
  'bot', 'patient', 'search', 'patient', 'patient',
];

export function parseOptions([runtime, seconds = '600', concurrency = '4', ...extra]) {
  assert.ok(['node', 'bun'].includes(runtime) && !extra.length, 'Usage: soak.mjs <node|bun> [seconds] [concurrency]');
  assert.ok(/^[1-9]\d*$/.test(seconds) && Number(seconds) <= 3600, 'Expected 1–3600 seconds');
  assert.ok(/^[1-9]\d*$/.test(concurrency) && Number(concurrency) <= 16, 'Expected 1–16 clients');
  return { runtime, seconds: Number(seconds), concurrency: Number(concurrency) };
}

function workload(kind, index, { patientIds, botId }) {
  const half = Math.floor(patientIds.length / 2);
  if (kind === 'patient') {
    const id = patientIds[index % patientIds.length];
    return { path: `/fhir/R4/Patient/${id}`, expected: { id } };
  }
  if (kind === 'bot') return { path: `/fhir/R4/Bot/${botId}/$execute`, body: {} };
  if (kind === 'search') {
    const patientId = patientIds[index % half];
    return { path: `/fhir/R4/Observation?subject=Patient/${patientId}&_sort=-date&_count=20`, expected: { patientId, entries: 20 } };
  }
  const patientId = patientIds[half + index % half];
  const entry = Array.from({ length: 3 }, (_, i) => ({
    request: { method: 'POST', url: 'Observation' },
    resource: observation(patientId, 3 * index + i),
  }));
  return { path: '/fhir/R4', body: { resourceType: 'Bundle', type: 'transaction', entry }, expected: { entries: 3 } };
}

export async function runSoak(options, fixture, send, { now = () => performance.now(), wait = sleep } = {}) {
  assert.ok(fixture.patientIds.length >= 2 && fixture.botId, 'Expected a seeded fixture');
  const counts = { patient: 0, search: 0, bot: 0, transaction: 0 };
  const samples = [];
  const errors = {};
  let readback = [];
  const started = now();
  const deadline = started + options.seconds * 1000;

  async function worker(client) {
    let next = started + client * 200 / options.concurrency;
    let step = Math.floor(client * mix.length / options.concurrency);
    while (true) {
      const due = Math.min(next, deadline);
      while (now() < due) await wait(Math.ceil(due - now()));
      const before = now();
      if (before >= deadline) return;
      next = before + 200;
      const kind = mix[step++ % mix.length];
      const spec = workload(kind, counts[kind]++, fixture);
      let ok = false;
      let status;
      try {
        const response = await send(spec.path, { body: spec.body });
        status = response.status;
        validateResponse(status, response.body, kind, spec.expected);
        if (kind === 'transaction') {
          const ids = response.body.entry.map(entry => entry.resource?.id);
          assert.ok(ids.every(Boolean) && new Set(ids).size === 3);
          readback = ids.map((id, i) => ({ id, expected: spec.body.entry[i].resource }));
        }
        ok = true;
      } catch (error) {
        const reason = status ? (status >= 300 ? `HTTP ${status}` : 'validation') :
          (error.name === 'TimeoutError' ? 'timeout' : 'transport');
        errors[reason] = (errors[reason] ?? 0) + 1;
      }
      samples.push({ kind, ok, ms: now() - before, minute: Math.floor((before - started) / 60000) });
    }
  }

  await Promise.all(Array.from({ length: options.concurrency }, (_, i) => worker(i)));
  const elapsedMs = now() - started;
  let persisted = 0;
  for (const { id, expected } of readback) {
    try {
      const { status, body } = await send(`/fhir/R4/Observation/${id}`);
      assert.equal(status, 200);
      assert.equal(body.resourceType, 'Observation');
      assert.equal(body.id, id);
      assert.equal(body.subject.reference, expected.subject.reference);
      assert.equal(body.valueQuantity.value, expected.valueQuantity.value);
      persisted++;
    } catch {
      errors.readback = (errors.readback ?? 0) + 1;
    }
  }

  const total = summarize(samples, elapsedMs);
  const byKind = Object.fromEntries(Object.keys(counts).map(kind =>
    [kind, summarize(samples.filter(sample => sample.kind === kind), elapsedMs)]));
  const minutes = Array.from({ length: Math.ceil(options.seconds / 60) }, (_, i) => {
    const duration = (i + 1) * 60000 < options.seconds * 1000 ? 60000 : elapsedMs - i * 60000;
    return { minute: i + 1, ...summarize(samples.filter(sample => sample.minute === i), duration) };
  });
  const passed = total.failures === 0 && persisted === 3 && Object.values(counts).every(Boolean) &&
    minutes.every(minute => minute.requests > 0) && elapsedMs >= options.seconds * 1000;
  return { ...options, ...total, byKind, minutes, errors, persisted, passed };
}

if (import.meta.main) {
  const options = parseOptions(process.argv.slice(2));
  const fixture = JSON.parse(readFileSync('/artifacts/fixture.json', 'utf8'));
  const accessToken = await token(fixture.clientId);
  const result = await runSoak(options, fixture, request.bind(null, accessToken));
  writeFileSync(`/artifacts/soak-${options.runtime}.json`, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
  if (!result.passed) process.exitCode = 1;
}
