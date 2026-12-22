import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { ok, resourceId, syntheticSecret, token } from './api.ts';
import { signedBinaryUrl, verifyStoredBinary } from './binary.ts';
import { createProject } from './fixture.ts';

const contentType = 'application/octet-stream';

async function sign() {
  const { accessToken: admin, projectId } = await createProject();
  const policy = await ok(admin, '/fhir/R4/AccessPolicy', { body: {
    resourceType: 'AccessPolicy', name: 'Synthetic Binary writer',
    resource: [{ resourceType: 'Binary', interaction: ['create', 'read', 'update'] }],
  } });
  const client = await ok(admin, `/admin/projects/${projectId}/client`, { body: {
    name: 'Synthetic Binary client', secret: syntheticSecret, accessPolicy: { reference: 'AccessPolicy/' + resourceId(policy) },
  } });
  const clientId = resourceId(client);
  const accessToken = await token(clientId);
  const binary = await ok(accessToken, '/fhir/R4/Binary', { body: { resourceType: 'Binary', contentType } });
  const id = resourceId(binary);
  const upload = await signedBinaryUrl(accessToken, id, 'PUT');
  const download = await signedBinaryUrl(accessToken, id, 'GET');
  return { clientId, id, upload, download };
}

async function put({ clientId, id, upload, download }: Awaited<ReturnType<typeof sign>>) {
  const bytes = randomBytes(256 * 1024 + 17);
  const response = await fetch(upload, {
    method: 'PUT', headers: { 'content-type': contentType }, body: bytes,
    signal: AbortSignal.timeout(30_000), redirect: 'error',
  });
  assert.equal(response.status, 200, 'Presigned PUT failed on the peer');
  const file = { id, size: bytes.length, sha256: Bun.CryptoHasher.hash('sha256', bytes, 'hex') };
  return { clientId, file, download };
}

export type StoredBinary = Awaited<ReturnType<typeof put>>;

if (Bun.argv[2] === 'sign') {
  console.log(JSON.stringify(await sign()));
} else if (Bun.argv[2] === 'put') {
  console.log(JSON.stringify(await put(await Bun.stdin.json())));
} else {
  assert.equal(Bun.argv[2], 'read');
  const writes: StoredBinary[] = await Bun.stdin.json();
  assert.ok(writes.length);
  for (const { clientId, file, download } of writes) {
    await verifyStoredBinary(await token(clientId), file, download);
  }
  console.log(JSON.stringify({ verified: writes.length }));
}
