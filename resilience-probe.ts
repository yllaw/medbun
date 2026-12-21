import assert from 'node:assert/strict';
import { baseUrl, ok, resourceId, token } from './api.ts';
import { uploadBinary, verifyBinary } from './binary.ts';
import { createProject, triggerSubscription, waitForTask } from './fixture.ts';

const requested = Bun.env.MEDBUN_BINARY_ENCODING;
assert.ok(requested === 'identity' || requested === 'gzip' || requested === 'br', 'Unsupported Binary encoding');
const encoding = requested;
const { projectId, clientId, accessToken } = await createProject();
const file = await uploadBinary(accessToken);
const system = 'https://example.test/recovery';
const committed = new Map<string, string>();
const tasks = new Map<string, string>();

async function write() {
  const value = crypto.randomUUID();
  const response = await fetch(baseUrl + '/fhir/R4/Patient', {
    method: 'POST', keepalive: false,
    headers: { authorization: 'Bearer ' + accessToken, 'content-type': 'application/fhir+json' },
    body: JSON.stringify({ resourceType: 'Patient', identifier: [{ system, value }] }),
    signal: AbortSignal.timeout(3000),
  }).catch(() => undefined);
  if (!response) return 'transport';
  if (!response.ok) {
    await response.text();
    return String(response.status);
  }
  assert.equal(response.status, 201);
  const id = resourceId(await response.json());
  assert.ok(!committed.has(id), 'Patient ID reused');
  committed.set(id, value);
  return 'saved';
}

async function verify() {
  const access = await token(clientId);
  await verifyBinary(access, file, encoding);
  if (encoding !== 'identity') await verifyBinary(access, file, 'identity');
  for (const [id, value] of committed) {
    const patient = await ok(access, '/fhir/R4/Patient/' + id);
    assert.equal(resourceId(patient), id);
    assert.deepEqual(patient.identifier, [{ system, value }]);
  }
  const marker = crypto.randomUUID();
  await triggerSubscription(projectId, access, marker);
  tasks.set(marker, await waitForTask(access, marker));
  for (const [key, id] of tasks) assert.equal(await waitForTask(access, key), id);
}

await verify();
for (const service of ['medplum-server', 'postgres', 'redis']) {
  const prefix = '/evidence/' + service;
  const signal = (name: string) => Bun.write(prefix + '-' + name, '');
  const seen = (name: string) => Bun.file(prefix + '-' + name).exists();
  assert.equal(await write(), 'saved', 'No successful write before ' + service + ' outage');
  await signal('ready');
  let attempts = 0;
  const errors: Record<string, number> = {};
  let duringOutage = 0;
  const deadline = performance.now() + 180_000;
  while (!await seen('started')) {
    assert.ok(performance.now() < deadline, 'Outage exceeded deadline');
    const during = await seen('down');
    const outcome = await write();
    attempts++;
    if (outcome !== 'saved') errors[outcome] = (errors[outcome] ?? 0) + 1;
    if (during && !await seen('started')) {
      duringOutage++;
      if (duringOutage === 2) await signal('observed');
    }
    await Bun.sleep(150);
  }
  const start = performance.now();
  for (;;) {
    const outcome = await write();
    attempts++;
    if (outcome === 'saved') break;
    errors[outcome] = (errors[outcome] ?? 0) + 1;
    assert.ok(performance.now() - start < 90_000, 'Writes never recovered after ' + service);
    await Bun.sleep(300);
  }
  const recoveryMs = Math.round(performance.now() - start);
  assert.equal(await write(), 'saved');
  await verify();
  const report = { service, encoding, attempts, errors, duringOutage, recoveryMs,
    verifiedWrites: committed.size, verifiedTasks: tasks.size };
  console.log(JSON.stringify(report));
  await Bun.write(prefix + '.json', JSON.stringify(report, null, 2));
  await signal('recovered');
}

const deadline = performance.now() + 240_000;
while (!await Bun.file('/evidence/restored').exists()) {
  assert.ok(performance.now() < deadline, 'Restore exceeded deadline');
  await Bun.sleep(300);
}
await verify();
console.log('Restored database, files and Task effects verified');
