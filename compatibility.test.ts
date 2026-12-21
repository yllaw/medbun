import { expect, test } from 'bun:test';
import { verifyBinaryResponse } from './binary.ts';
import { completedTask, pendingTask, verifyRetryHistory } from './fixture.ts';
import { checkNotification } from './websocket.ts';

test('Binary reads reject truncation, changed bytes and the wrong media type', async () => {
  const bytes = new Uint8Array([0, 128, 255, 13, 10]);
  const file = { id: 'file', size: bytes.length, sha256: Bun.CryptoHasher.hash('sha256', bytes, 'hex') };
  const response = (body: Uint8Array<ArrayBuffer>, type = 'application/octet-stream') =>
    new Response(body, { headers: { 'content-type': type } });
  await verifyBinaryResponse(response(bytes), file);
  await expect(verifyBinaryResponse(response(bytes.slice(1)), file)).rejects.toThrow('length');
  await expect(verifyBinaryResponse(response(bytes.toReversed()), file)).rejects.toThrow('content');
  await expect(verifyBinaryResponse(response(bytes, 'text/plain'), file)).rejects.toThrow();
});

test('a WebSocket event must follow binding and match the subscription, focus and delivered Patient', () => {
  const reference = 'Subscription/test';
  const marker = { system: 'https://example.test/websocket', value: 'match' };
  const status = { resourceType: 'SubscriptionStatus', status: 'active', subscription: { reference } };
  const message = (type: string, focus = 'Patient/test') => ({
    resourceType: 'Bundle', type: 'history',
    entry: [
      { resource: { ...status, type, notificationEvent: [{ focus: { reference: focus } }] } },
      { resource: { resourceType: 'Patient', id: 'test', identifier: [marker] } },
    ],
  });
  const event = message('event-notification');
  expect(checkNotification(message('handshake'), reference, marker)).toBe('handshake');
  expect(checkNotification(message('heartbeat'), reference, marker, 'test')).toBe('heartbeat');
  expect(checkNotification(event, reference, marker, 'test')).toBe('event-notification');
  expect(() => checkNotification(event, reference, marker)).toThrow();
  expect(() => checkNotification(event, 'Subscription/other', marker, 'test')).toThrow();
  expect(() => checkNotification(message('event-notification', 'Patient/other'), reference, marker, 'test')).toThrow();
  expect(() => checkNotification(event, reference, { ...marker, value: 'other' }, 'test')).toThrow();
});

test('replacement requires one unfinished Task for the original Patient before stopping the worker', () => {
  const task = { resourceType: 'Task', id: 'first', status: 'in-progress', for: { reference: 'Patient/test' } };
  const entry = [{ resource: task }];
  expect(pendingTask({ entry: [] }, 'test')).toBeUndefined();
  expect(pendingTask({ entry }, 'test')).toBe('first');
  expect(() => pendingTask({ entry }, 'other')).toThrow();
  expect(() => pendingTask({ entry, total: 2 }, 'test')).toThrow('duplicate');
  expect(() => pendingTask({ entry: [...entry, ...entry] }, 'test')).toThrow('duplicate');
  expect(() => pendingTask({ entry: [{ resource: { ...task, status: 'completed' } }] }, 'test')).toThrow();
});

test('retry evidence requires the original Task to transition from in-progress to completed for the same Patient', () => {
  const version = (status: string, id = 'task') => ({
    resource: { resourceType: 'Task', id, status, for: { reference: 'Patient/test' } },
  });
  const first = version('in-progress');
  const last = version('completed');
  const history = { entry: [last, first] };
  expect(completedTask({ entry: [first] })).toBeUndefined();
  verifyRetryHistory(history, 'task', 'test');
  expect(() => verifyRetryHistory({ entry: [last] }, 'task', 'test')).toThrow();
  expect(() => verifyRetryHistory({ entry: [first, last] }, 'task', 'test')).toThrow();
  expect(() => verifyRetryHistory({ entry: [last, version('in-progress', 'other')] }, 'task', 'test')).toThrow();
  expect(() => verifyRetryHistory(history, 'task', 'other')).toThrow();
});
