import assert from 'node:assert/strict';
import { on } from 'node:events';
import { assertObject, baseUrl, entries, ok, request, resourceId } from './api.ts';

type Identifier = { system: string; value: string };

export function checkNotification(bundle: unknown, reference: string, marker: Identifier, patientId?: string) {
  assertObject(bundle);
  assert.equal(bundle.resourceType, 'Bundle');
  assert.equal(bundle.type, 'history');
  const [first, second] = entries(bundle);
  assertObject(first);
  const status = first.resource;
  assertObject(status);
  assert.equal(status.resourceType, 'SubscriptionStatus');
  assert.equal(status.status, 'active');
  assert.deepEqual(status.subscription, { reference });
  if (status.type === 'heartbeat') return 'heartbeat';
  if (!patientId) {
    assert.equal(status.type, 'handshake');
    return 'handshake';
  }
  assert.equal(status.type, 'event-notification');
  assert.partialDeepStrictEqual(status.notificationEvent, [{ focus: { reference: `Patient/${patientId}` } }]);
  assertObject(second);
  assert.partialDeepStrictEqual(second.resource, { resourceType: 'Patient', id: patientId, identifier: [marker] });
  return 'event-notification';
}

export async function checkWebSocket(accessToken: string): Promise<void> {
  const marker = { system: 'https://example.test/websocket', value: crypto.randomUUID() };
  const subscription = await ok(accessToken, '/fhir/R4/Subscription', { body: {
    resourceType: 'Subscription', status: 'active', reason: 'Synthetic WebSocket delivery check',
    criteria: `Patient?identifier=${marker.system}|${marker.value}`, channel: { type: 'websocket' },
  } });
  const reference = `Subscription/${resourceId(subscription)}`;
  const path = `/fhir/R4/${reference}`;
  let socket: WebSocket | undefined;
  try {
    const binding = await ok(accessToken, `${path}/$get-ws-binding-token`);
    assert.equal(binding.resourceType, 'Parameters');
    assert.ok(Array.isArray(binding.parameter));
    const token: unknown = binding.parameter.find(p => p.name === 'token')?.valueString;
    assert.ok(typeof token === 'string' && token, 'Missing WebSocket binding token');
    const url = `${baseUrl.replace(/^http/, 'ws')}/ws/subscriptions-r4`;
    assert.ok(binding.parameter.some(p => p.name === 'websocket-url' && p.valueUrl === url), 'Wrong WebSocket URL');

    socket = new WebSocket(url);
    socket.onopen = () => socket?.send(JSON.stringify({ type: 'bind-with-token', payload: { token } }));
    let patientId: string | undefined;
    const signal = AbortSignal.timeout(30_000);
    for await (const [message] of on(socket, 'message', { signal, close: ['close', 'error'] })) {
      const type = checkNotification(JSON.parse(message.data), reference, marker, patientId);
      if (type === 'event-notification') return;
      if (type === 'handshake') {
        const patient = await ok(accessToken, '/fhir/R4/Patient', { body: { resourceType: 'Patient', identifier: [marker] } });
        patientId = resourceId(patient);
      }
    }
    throw new Error('WebSocket closed before delivering the Patient notification');
  } finally {
    socket?.close();
    const result = await request(accessToken, path, { method: 'DELETE' });
    assert.ok([200, 204, 404].includes(result.status), `Subscription cleanup returned HTTP ${result.status}`);
  }
}
