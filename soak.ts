import assert from 'node:assert/strict';
import { assertObject, entries, type observation, readFixture, request, resourceId, token, workload } from './api.ts';
import { summarize, validateResponse, type Sample } from './metrics.ts';

const mix = [
  'patient', 'search', 'patient', 'bot', 'patient',
  'search', 'patient', 'patient', 'transaction', 'patient',
  'search', 'patient', 'patient', 'search', 'patient',
  'bot', 'patient', 'search', 'patient', 'patient',
] as const;

type Options = { runtime: 'node' | 'bun'; seconds: number; concurrency: number };
type Send = (path: string, options?: { body: ReturnType<typeof workload>['body'] }) =>
  Promise<{ status: number; body: unknown }>;
type Clock = { now: () => number; wait: (ms: number) => void | Promise<void> };

export function parseOptions([runtime, seconds = '600', concurrency = '4', ...extra]: string[]): Options {
  assert.ok((runtime === 'node' || runtime === 'bun') && !extra.length, 'Usage: soak.ts <node|bun> [seconds] [concurrency]');
  assert.ok(/^[1-9]\d*$/.test(seconds) && Number(seconds) <= 3600, 'Expected 1–3600 seconds');
  assert.ok(/^[1-9]\d*$/.test(concurrency) && Number(concurrency) <= 16, 'Expected 1–16 clients');
  return { runtime, seconds: Number(seconds), concurrency: Number(concurrency) };
}

export async function runSoak(
  options: Options,
  fixture: { patientIds: string[]; botId: string },
  send: Send,
  { now, wait }: Clock = { now: () => performance.now(), wait: Bun.sleep },
) {
  const { patientIds, botId } = fixture;
  const half = Math.floor(patientIds.length / 2);
  assert.ok(half && botId, 'Expected a seeded fixture');
  const counts = { patient: 0, search: 0, bot: 0, transaction: 0 };
  const samples: (Sample & { kind: keyof typeof counts; minute: number })[] = [];
  const errors: Record<string, number> = {};
  let readback: { id: string; expected: ReturnType<typeof observation> }[] = [];
  const started = now();
  const deadline = started + options.seconds * 1000;

  async function worker(client: number) {
    let next = started + client * 200 / options.concurrency;
    let step = Math.floor(client * mix.length / options.concurrency);
    while (true) {
      const due = Math.min(next, deadline);
      while (now() < due) await wait(Math.ceil(due - now()));
      const before = now();
      if (before >= deadline) return;
      next = before + 200;
      const kind = mix[step++ % mix.length];
      const index = counts[kind]++;
      const slot = kind === 'transaction' ? half + index % half : index % (kind === 'search' ? half : patientIds.length);
      const spec = workload(kind, patientIds[slot], botId, 3 * index);
      let ok = false;
      let status: number | undefined;
      try {
        const response = await send(spec.path, { body: spec.body });
        status = response.status;
        validateResponse(status, response.body, spec);
        if (spec.kind === 'transaction') {
          const ids = entries(response.body).map(entry => {
            assertObject(entry);
            return resourceId(entry.resource);
          });
          assert.equal(new Set(ids).size, 3);
          const writes = spec.body.entry;
          readback = ids.map((id, i) => ({ id, expected: writes[i].resource }));
        }
        ok = true;
      } catch (error) {
        const reason = status ? (status >= 300 ? `HTTP ${status}` : 'validation') :
          (error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'transport');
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
      assertObject(body);
      assert.equal(body.resourceType, 'Observation');
      assertObject(body.subject);
      assertObject(body.valueQuantity);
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
  const options = parseOptions(Bun.argv.slice(2));
  const fixture = await readFixture();
  const accessToken = await token(fixture.clientId);
  const result = await runSoak(options, fixture, request.bind(null, accessToken));
  await Bun.write(`/artifacts/soak-${options.runtime}.json`, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
  if (!result.passed) process.exitCode = 1;
}
