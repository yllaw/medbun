import assert from 'node:assert/strict';
import { baseUrl, ok, resourceId, token } from './api.ts';
import { uploadBinary, verifyBinary } from './binary.ts';
import { createProject, triggerSubscription, waitForTask } from './fixture.ts';
import { reconcileWrites, system } from './resilience-writes.ts';

const requested = Bun.env.MEDBUN_BINARY_ENCODING;
assert.ok(requested === 'identity' || requested === 'gzip' || requested === 'br', 'Unsupported Binary encoding');
const encoding = requested;
const { projectId, clientId, accessToken } = await createProject();
const file = await uploadBinary(accessToken);
const committed = new Map<string, string>();
const ambiguous = new Set<string>();
const tasks = new Map<string, string>();

async function write() {
  const value = crypto.randomUUID();
  const deadline = AbortSignal.timeout(3000);
  const result = await fetch(baseUrl + '/fhir/R4/Patient', {
    method: 'POST', keepalive: false,
    headers: { authorization: 'Bearer ' + accessToken, 'content-type': 'application/fhir+json' },
    body: JSON.stringify({ resourceType: 'Patient', identifier: [{ system, value }] }),
    signal: deadline,
  }).then(async response => ({ status: response.status, body: await response.text() })).catch(() => undefined);
  if (!result) {
    ambiguous.add(value);
    return deadline.aborted ? 'timeout' : 'transport';
  }
  if (result.status >= 400) return String(result.status);
  assert.equal(result.status, 201);
  const id = resourceId(JSON.parse(result.body));
  assert.ok(!committed.has(value), 'Patient identifier reused');
  committed.set(value, id);
  return 'saved';
}

async function verify() {
  const access = await token(clientId);
  const writes = await reconcileWrites(committed, ambiguous, value =>
    ok(access, '/fhir/R4/Patient?' + new URLSearchParams({ identifier: system + '|' + value, _count: '2' })));
  await verifyBinary(access, file, encoding);
  if (encoding !== 'identity') await verifyBinary(access, file, 'identity');
  const marker = crypto.randomUUID();
  await triggerSubscription(projectId, access, marker);
  tasks.set(marker, await waitForTask(access, marker));
  for (const [key, id] of tasks) assert.equal(await waitForTask(access, key), id);
  return { ...writes, verifiedTasks: tasks.size };
}

async function interrupt(service: string) {
  const prefix = '/evidence/' + service;
  const signal = (name: string) => Bun.write(prefix + '-' + name, '');
  const seen = (name: string) => Bun.file(prefix + '-' + name).exists();
  let attempts = 0;
  const errors: Record<string, number> = {};
  let duringOutage = 0;
  let recoveryMs: number | null = null;
  let verified: Awaited<ReturnType<typeof verify>> | undefined;
  async function attempt() {
    const outcome = await write();
    attempts++;
    if (outcome !== 'saved') errors[outcome] = (errors[outcome] ?? 0) + 1;
    return outcome;
  }
  try {
    assert.equal(await write(), 'saved', 'No successful write before ' + service + ' outage');
    await signal('ready');
    const deadline = performance.now() + 180_000;
    while (!await seen('started')) {
      assert.ok(performance.now() < deadline, 'Outage exceeded deadline');
      const during = await seen('down');
      await attempt();
      if (during && !await seen('started')) {
        duringOutage++;
        if (duringOutage === 2) await signal('observed');
      }
      await Bun.sleep(150);
    }
    const start = performance.now();
    for (;;) {
      const outcome = await attempt();
      const elapsed = performance.now() - start;
      assert.ok(elapsed < 90_000, 'Writes never recovered after ' + service);
      if (outcome === 'saved') {
        recoveryMs = Math.floor(elapsed);
        break;
      }
      await Bun.sleep(300);
    }
    assert.equal(await write(), 'saved');
    verified = await verify();
  } finally {
    const report = { service, encoding, attempts, errors, duringOutage, recoveryMs, acknowledged: committed.size,
      ambiguous: ambiguous.size, ...verified, passed: !!verified };
    console.log(JSON.stringify(report));
    await Bun.write(prefix + '.json', JSON.stringify(report, null, 2));
  }
  await signal('recovered');
}

await verify();
if (Bun.env.MEDBUN_POSTGRES_ONLY === '1') {
  await interrupt('postgres');
} else {
  for (const service of ['medplum-server', 'postgres', 'redis']) await interrupt(service);
  const deadline = performance.now() + 240_000;
  while (!await Bun.file('/evidence/restored').exists()) {
    assert.ok(performance.now() < deadline, 'Restore exceeded deadline');
    await Bun.sleep(300);
  }
  await verify();
  console.log('Restored database, files and Task effects verified');
}
