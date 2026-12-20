import { test } from 'bun:test';
import * as fc from 'fast-check';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { verifyBinaryResponse } from './binary.ts';
import { completedTask, verifyRetryHistory } from './fixture.ts';
import { selectTag } from './release.ts';
import { testSeed } from './test-seed.ts';
import { checkNotification } from './websocket.ts';

const options = { seed: testSeed, numRuns: 1000 };

test('only a bound WebSocket can deliver a matching Patient', async () => {
  const frames = fc.array(fc.constantFrom('handshake', 'heartbeat', 'event-notification'), { minLength: 1, maxLength: 8 });
  const mismatch = fc.constantFrom('none', 'subscription', 'focus', 'id', 'identifier');
  await fc.assert(fc.property(fc.uuid(), fc.uuid(), frames, mismatch, (sub, id, sequence, fault) => {
    const reference = `Subscription/${sub}`;
    const marker = { system: 'https://example.test/websocket', value: id };
    let bound = false;
    for (const type of sequence) {
      const status = {
        resourceType: 'SubscriptionStatus', type, status: 'active',
        subscription: { reference: fault === 'subscription' ? 'Subscription/other' : reference },
        notificationEvent: [{ focus: { reference: fault === 'focus' ? 'Patient/other' : `Patient/${id}` } }],
      };
      const patient = {
        resourceType: 'Patient', id: fault === 'id' ? 'other' : id,
        identifier: [fault === 'identifier' ? { ...marker, value: 'other' } : marker],
      };
      const entry = [{ resource: status }, { resource: patient }];
      const bundle = { resourceType: 'Bundle', type: 'history', entry };
      const read = () => checkNotification(bundle, reference, marker, bound ? id : undefined);
      const invalidDelivery = type === 'event-notification' && (!bound || fault !== 'none');
      if (fault === 'subscription' || (type === 'handshake' && bound) || invalidDelivery) {
        assert.throws(read, assert.AssertionError);
        break;
      }
      assert.equal(read(), type);
      if (type === 'event-notification') break;
      if (type === 'handshake') bound = true;
    }
  }), options);
});

test('a Task search must have a single completed match before returning its ID', async () => {
  const status = fc.constantFrom('in-progress', 'completed', 'failed', 'ready');
  await fc.assert(fc.property(fc.uuid(), status, fc.nat(3), fc.boolean(), (id, state, count, paged) => {
    const entry = Array.from({ length: paged ? Math.min(count, 1) : count }, () => ({
      resource: { resourceType: 'Task', id, status: state },
    }));
    const read = () => completedTask(paged ? { entry, total: count } : { entry });
    if (count === 0 || (count === 1 && state === 'in-progress')) assert.equal(read(), undefined);
    else if (count === 1 && state === 'completed') assert.equal(read(), id);
    else assert.throws(read, assert.AssertionError);
  }), options);
});

test('retry history must show exactly one transition for the same Task and Patient', async () => {
  const states = fc.array(fc.constantFrom('in-progress', 'completed', 'failed'), { maxLength: 4 });
  const histories = fc.oneof(states, fc.constant(['in-progress', 'completed']));
  await fc.assert(fc.property(fc.uuid(), fc.uuid(), histories, (id, patient, history) => {
    const entry = history.toReversed().map(status => ({
      resource: { resourceType: 'Task', id, status, for: { reference: `Patient/${patient}` } },
    }));
    const verify = () => verifyRetryHistory({ entry }, id, patient);
    if (history.length !== 2 || history[0] !== 'in-progress' || history[1] !== 'completed') {
      assert.throws(verify, assert.AssertionError);
      return;
    }
    verify();
    entry[0].resource.id = 'other';
    assert.throws(verify, assert.AssertionError);
    entry[0].resource.id = id;
    entry[1].resource.for.reference = 'Patient/other';
    assert.throws(verify, assert.AssertionError);
  }), options);
});

test('binary response verification catches corruption at any byte or bit', async () => {
  const bytes = fc.uint8Array({ minLength: 1, maxLength: 4096 });
  await fc.assert(fc.asyncProperty(bytes, fc.nat(), fc.nat(7), async (original, index, bit) => {
    const file = { id: 'test', size: original.length, sha256: createHash('sha256').update(original).digest('hex') };
    const verify = (body: Uint8Array<ArrayBuffer>) =>
      verifyBinaryResponse(new Response(body, { headers: { 'content-type': 'application/octet-stream' } }), file);
    await verify(original);
    const changed = original.slice();
    changed[index % original.length] ^= 1 << bit;
    await assert.rejects(verify(changed), assert.AssertionError);
    await assert.rejects(verify(original.slice(1)), assert.AssertionError);
  }), options);
});

test('stable releases use numeric ordering and resolve annotated tags to the peeled commit', async () => {
  const tag = fc.record({ parts: fc.tuple(fc.nat(10), fc.nat(50), fc.nat(100)), annotated: fc.boolean() });
  const tags = fc.uniqueArray(tag, { minLength: 1, maxLength: 10, selector: t => t.parts.join('.') });
  await fc.assert(fc.property(tags, releases => {
    const refs = [`${'f'.repeat(40)} refs/tags/v999.0.0-rc.1`];
    const candidates = releases.map(({ parts, annotated }, i) => {
      const version = parts.join('.');
      const commit = String(i + 1).padStart(40, '0');
      const ref = `refs/tags/v${version}`;
      refs.push(`${annotated ? 'a'.repeat(40) : commit} ${ref}`);
      if (annotated) refs.push(`${commit} ${ref}^{}`);
      return { parts, expected: { version, commit } };
    });
    const [latest] = candidates.toSorted(({ parts: a }, { parts: b }) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2]);
    assert.deepEqual(selectTag(refs.join('\n')), latest.expected);
    const first = candidates[0].expected;
    assert.deepEqual(selectTag(refs.toReversed().join('\n'), first.version), first);
  }), options);
});
