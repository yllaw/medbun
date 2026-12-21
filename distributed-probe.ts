import assert from 'node:assert/strict';
import { assertObject, baseUrl, ok, resourceId, token } from './api.ts';
import { uploadBinary, verifyBinary, verifyBinaryResponse } from './binary.ts';
import { createProject, triggerSubscription, waitForTask } from './fixture.ts';

async function write() {
  const { accessToken, clientId, projectId } = await createProject();
  const file = await uploadBinary(accessToken);
  const result = await ok(accessToken, `/fhir/R4/Binary/${file.id}/$presigned-url`);
  assert.ok(Array.isArray(result.parameter));
  const [output] = result.parameter;
  assertObject(output);
  assert.equal(output.name, 'url');
  const url = output.valueUri;
  assert.ok(typeof url === 'string' && url.startsWith(`${baseUrl}/storage/${file.id}/`));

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
  await verifyBinary(access, file);
  const download = await fetch(url, { signal: AbortSignal.timeout(30_000), redirect: 'error' });
  assert.equal(download.status, 200, 'Previously signed URL failed on this replica');
  await verifyBinaryResponse(download, file);

  const store = new Bun.S3Client({ bucket: 'medbun', endpoint: Bun.env.AWS_ENDPOINT_URL_S3 });
  const objects = await store.list({ prefix: `binary/${file.id}/` });
  assert.ok(objects.contents && objects.contents.length === 1, 'Expected one stored S3 object for the Binary');
  const signed = store.presign(objects.contents[0].key);
  await verifyBinaryResponse(await fetch(signed, { signal: AbortSignal.timeout(30_000), redirect: 'error' }), file);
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
