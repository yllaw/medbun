import assert from 'node:assert/strict';
import { ok, resourceId, token } from './api.ts';
import { signedBinaryUrl, uploadBinary, verifyStoredBinary } from './binary.ts';
import { createProject, triggerSubscription, waitForTask } from './fixture.ts';

async function write() {
  const { accessToken, clientId, projectId } = await createProject();
  const file = await uploadBinary(accessToken);
  const url = await signedBinaryUrl(accessToken, file.id, 'GET');

  const marker = crypto.randomUUID();
  const patientId = await triggerSubscription(projectId, accessToken, marker);
  const taskId = await waitForTask(accessToken, marker);
  return { clientId, file, url, marker, patientId, taskId };
}

export type Write = Awaited<ReturnType<typeof write>>;

async function read({ clientId, file, url, marker, patientId, taskId }: Write) {
  const access = await token(clientId);
  const patient = await ok(access, '/fhir/R4/Patient/' + patientId);
  assert.equal(resourceId(patient), patientId);
  assert.deepEqual(patient.identifier, [{ system: 'https://example.test/worker', value: marker }]);
  assert.equal(await waitForTask(access, marker), taskId);
  await verifyStoredBinary(access, file, url);
}

if (Bun.argv[2] === 'write') {
  console.log(JSON.stringify(await write()));
} else {
  assert.equal(Bun.argv[2], 'read');
  const writes: Write[] = await Bun.file('/scenario/writes.json').json();
  assert.ok(writes.length);
  for (const item of writes) await read(item);
  console.log(JSON.stringify({ verified: writes.length }));
}
