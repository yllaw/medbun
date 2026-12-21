import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { assertObject, baseUrl, resourceId } from './api.ts';

const contentType = 'application/octet-stream';
const endpoint = `${baseUrl}/fhir/R4/Binary`;
type BinaryFile = { id: string; size: number; sha256: string };

export async function uploadBinary(access: string): Promise<BinaryFile> {
  const bytes = randomBytes(256 * 1024 + 17);
  const response = await fetch(endpoint, {
    method: 'POST', signal: AbortSignal.timeout(30_000), body: bytes,
    headers: { authorization: `Bearer ${access}`, 'content-type': contentType, accept: 'application/fhir+json' },
  });
  assert.equal(response.status, 201, 'Binary upload failed');
  const binary: unknown = await response.json();
  assertObject(binary);
  assert.equal(binary.resourceType, 'Binary');
  assert.equal(binary.contentType, contentType);
  return { id: resourceId(binary), size: bytes.length, sha256: Bun.CryptoHasher.hash('sha256', bytes, 'hex') };
}

export async function verifyBinary(access: string, file: BinaryFile, encoding?: 'identity' | 'gzip' | 'br') {
  const headers = new Headers({ authorization: `Bearer ${access}`, accept: contentType });
  if (encoding) headers.set('accept-encoding', encoding);
  const response = await fetch(`${endpoint}/${file.id}`, {
    signal: AbortSignal.timeout(30_000), headers,
  });
  if (encoding) assert.equal(response.headers.get('content-encoding') ?? 'identity', encoding);
  await verifyBinaryResponse(response, file);
}

export async function verifyBinaryResponse(response: Response, file: BinaryFile) {
  assert.equal(response.status, 200, 'Binary download failed');
  assert.equal(response.headers.get('content-type'), contentType);
  const bytes = await response.bytes();
  assert.equal(bytes.length, file.size, 'Stored binary length changed');
  assert.equal(Bun.CryptoHasher.hash('sha256', bytes, 'hex'), file.sha256, 'Stored binary content changed');
}
