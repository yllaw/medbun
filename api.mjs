import assert from 'node:assert/strict';

export const baseUrl = 'http://server:8103';
export const syntheticSecret = 'synthetic-local-only';
export const adminId = '11111111-1111-4111-8111-111111111111';

export async function token(clientId = adminId, secret = syntheticSecret) {
  const response = await fetch(`${baseUrl}/oauth2/token`, {
    method: 'POST', signal: AbortSignal.timeout(30000),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: secret }),
  });
  assert.equal(response.status, 200, `OAuth status ${response.status}`);
  const body = await response.json();
  assert.ok(body.access_token);
  return body.access_token;
}

export async function request(accessToken, path, { body, method = body ? 'POST' : 'GET', headers = {} } = {}) {
  const response = await fetch(baseUrl + path, {
    method, signal: AbortSignal.timeout(60000),
    headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/fhir+json', 'x-medplum': 'extended', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: response.status, body: data, headers: Object.fromEntries(response.headers) };
}

export async function ok(accessToken, path, options) {
  const result = await request(accessToken, path, options);
  assert.ok(result.status >= 200 && result.status < 300,
    `${path}: HTTP ${result.status}: ${JSON.stringify(result.body).slice(0, 700)}`);
  return result.body;
}

export function observation(patientId, index = 0) {
  return {
    resourceType: 'Observation', status: 'final',
    code: { coding: [{ system: 'https://example.test/prototype-codes', code: 'synthetic-measurement', display: 'Synthetic benchmark measurement' }] },
    subject: { reference: `Patient/${patientId}` },
    effectiveDateTime: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
    valueQuantity: { value: index, unit: 'synthetic units' },
  };
}
