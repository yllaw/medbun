import assert from 'node:assert/strict';

export const baseUrl = 'http://server:8103';
export const syntheticSecret = 'synthetic-local-only';
const adminId = '11111111-1111-4111-8111-111111111111';

export function assertObject(value: unknown): asserts value is Record<string, unknown> {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value), 'Expected an object');
}

export function resourceId(value: unknown): string {
  assertObject(value);
  assert.ok(typeof value.id === 'string' && value.id, 'Expected a resource ID');
  return value.id;
}

export function entries(value: unknown): unknown[] {
  assertObject(value);
  assert.ok(Array.isArray(value.entry), 'Expected bundle entries');
  return value.entry;
}

function assertPatients(ids: unknown): asserts ids is [string, ...string[]] {
  assert.ok(Array.isArray(ids) && ids.length && ids.every(id => typeof id === 'string' && id));
}

export async function readFixture() {
  const fixture: unknown = await Bun.file('/artifacts/fixture.json').json();
  assertObject(fixture);
  const { patientIds, clientId, projectId, botId } = fixture;
  assertPatients(patientIds);
  assert.ok(typeof clientId === 'string' && clientId);
  assert.ok(typeof projectId === 'string' && projectId);
  assert.ok(typeof botId === 'string' && botId);
  return { patientIds, clientId, projectId, botId };
}

export async function token(clientId = adminId, secret = syntheticSecret) {
  const response = await fetch(`${baseUrl}/oauth2/token`, {
    method: 'POST', signal: AbortSignal.timeout(30000),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: secret }),
  });
  assert.equal(response.status, 200, `OAuth status ${response.status}`);
  const body: unknown = await response.json();
  assertObject(body);
  assert.ok(typeof body.access_token === 'string' && body.access_token);
  return body.access_token;
}

type RequestOptions = { body?: object; method?: string; headers?: Record<string, string> };

export async function request(accessToken: string, path: string, options: RequestOptions = {}) {
  const { body, method = body ? 'POST' : 'GET', headers = {} } = options;
  const response = await fetch(baseUrl + path, {
    method, signal: AbortSignal.timeout(60000),
    headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/fhir+json', 'x-medplum': 'extended', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data: unknown;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: response.status, body: data, headers: Object.fromEntries(response.headers) };
}

export async function ok(accessToken: string, path: string, options?: RequestOptions) {
  const result = await request(accessToken, path, options);
  assert.ok(result.status >= 200 && result.status < 300,
    `${path}: HTTP ${result.status}: ${JSON.stringify(result.body).slice(0, 700)}`);
  assertObject(result.body);
  return result.body;
}

export function observation(patientId: string, index = 0) {
  return {
    resourceType: 'Observation', status: 'final',
    code: { coding: [{ system: 'https://example.test/prototype-codes', code: 'synthetic-measurement', display: 'Synthetic benchmark measurement' }] },
    subject: { reference: `Patient/${patientId}` },
    effectiveDateTime: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
    valueQuantity: { value: index, unit: 'synthetic units' },
  };
}

export function workload(kind: string, patientId: string, botId: string, offset = 0) {
  if (kind === 'patient') return { kind, path: `/fhir/R4/Patient/${patientId}`, id: patientId, body: undefined } as const;
  if (kind === 'search') {
    return { kind, path: `/fhir/R4/Observation?subject=Patient/${patientId}&_sort=-date&_count=20`,
      patientId, entries: 20, body: undefined } as const;
  }
  if (kind === 'bot') return { kind, path: `/fhir/R4/Bot/${botId}/$execute`, body: {} } as const;
  if (kind === 'transaction') {
    const entry = Array.from({ length: 3 }, (_, i) => ({
      request: { method: 'POST', url: 'Observation' }, resource: observation(patientId, offset + i),
    }));
    return { kind, path: '/fhir/R4', body: { resourceType: 'Bundle', type: 'transaction', entry }, entries: 3 } as const;
  }
  throw new Error(`Unknown workload ${kind}`);
}
