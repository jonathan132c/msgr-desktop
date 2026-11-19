// MSGR-12.7-DESKTOP AC1/AC2, split out of sync.test.mjs for the size gate (same production path, fixtures/sync/harness.mjs):
// another own device (e.g. a second linked computer). msgr-server takes an own-aci batch only when it addresses EVERY other
// own device (storeBatch 409 missing/extra, 410 stale), so a request to the phone alone would be parked on every attempt.
// Fakes exist only at the network, clock and timer edges. Every wait is on a production settled() signal, bounded and named.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readApplied, rerequestAfterMs } from '../dist/main/sync.js';
import { syncHarness } from './fixtures/sync/harness.mjs';
import { chunkSnapshot, signalDevice, vector } from './fixtures/sync/phone.mjs';

const expected = JSON.parse(vector.snapshot);
const appliedRows = (h) => { const a = readApplied(h.store()); return a && { contacts: a.contacts, groups: a.groups, conversations: a.conversations, settings: a.settings }; };
const vectorRows = { contacts: expected.contacts, groups: expected.groups, conversations: expected.conversations, settings: expected.settings };
/** Start, let the request go out, and have the phone read it: the session both ends now share. */
async function requested(options) {
  const h = await syncHarness(options);
  await h.sync.start(); await h.settled('request queued and flushed');
  const docs = await h.phoneReads();
  return { h, docs };
}
const paths = (h) => h.requests.map((r) => `${r.method} ${r.path}`);
const addressed = (body) => body.messages.map((m) => [m.destinationDeviceId, m.destinationRegistrationId, m.type]);

test('AC1 another own device: the 409 corrects the batch to every other own device; the phone gets the request, the other device the filler, and the snapshot applies', async () => {
  const { h, docs } = await requested({ others: 1 });
  try {
    const [, other] = h.live;
    assert.deepEqual(h.answers, [409, 200], 'the phone-only batch was refused once, the corrected batch stored');
    assert.deepEqual(paths(h), [`GET /v1/keys/${h.ctx.aci}/1`, `PUT /v1/messages/${h.ctx.aci}`, `GET /v1/keys/${h.ctx.aci}/${other.deviceId}`,
      `PUT /v1/messages/${h.ctx.aci}`], 'the missing device\'s bundle was fetched once, before the corrected send');
    assert.deepEqual(addressed(h.sends()[1]), [[1, h.phone.registrationId, 'sync'], [other.deviceId, other.registrationId, 'sync']]);
    assert.deepEqual(docs, [vector.request], 'the phone reads the producer vector\'s request document');
    assert.deepEqual(await h.reads(other), ['{"v":1}'], 'the other own device reads only the filler');
    assert.deepEqual(h.mailbox.counts(), { pending: 0, parked: 1 }, 'only the first, uncorrected request is parked');
    await h.deliver(await h.frames(vector.chunks));
    assert.deepEqual(appliedRows(h), vectorRows);
    assert.equal(h.sync.status().state, 'applied');
    assert.equal(h.armed().length, 0, 'no re-request once applied');
  } finally { await h.cleanup(); }
});

test('AC2 another own device: the corrected set is persisted, so timer re-requests and a restart are stored at once and park nothing more', async () => {
  const { h } = await requested({ others: 1 });
  let h2 = null;
  try {
    const [timer] = h.armed();
    h.clock.now += rerequestAfterMs;
    timer.fn(); await h.settled('timer re-request flushed');
    assert.deepEqual(h.answers, [409, 200, 200], 'the timer re-request addressed both devices first time');
    assert.deepEqual(await h.phoneReads(), [vector.request.replace(String(vector.timestamp), String(vector.timestamp + rerequestAfterMs))]);
    h2 = await h.restart();
    await h2.sync.start(); await h2.settled('restart: re-request flushed');
    assert.deepEqual(h2.answers, [200], 'after a restart the persisted set is addressed directly');
    assert.equal(h2.requests.filter((r) => r.method === 'GET').length, 0, 'the persisted sessions are reused, no bundle fetched');
    assert.deepEqual(h2.mailbox.counts(), { pending: 0, parked: 1 }, 'still only the one first request parked');
    await h2.deliver(await h2.frames(chunkSnapshot(undefined, { timestamp: vector.timestamp + 1 })));
    assert.deepEqual(appliedRows(h2), vectorRows);
  } finally { if (h2) await h2.cleanup(); else await h.cleanup(); }
});

test('AC2 own-device changes: a relinked device (410 stale) gets a fresh session, an unlinked one (409 extra) is dropped; each converges in one corrected send', async () => {
  const { h } = await requested({ others: 1 });
  try {
    const id = h.live[1].deviceId;
    h.live[1] = h.ownDevice(id, 9001);
    h.clock.now += rerequestAfterMs;
    h.armed()[0].fn(); await h.settled('stale re-request');
    assert.deepEqual(h.answers.slice(2), [410, 200]);
    assert.deepEqual(paths(h).slice(4), [`PUT /v1/messages/${h.ctx.aci}`, `GET /v1/keys/${h.ctx.aci}/${id}`, `PUT /v1/messages/${h.ctx.aci}`]);
    assert.deepEqual(addressed(h.sends().at(-1))[1], [id, 9001, 'sync'], 'the relinked device\'s new session is addressed');
    assert.deepEqual(await h.reads(h.live[1]), ['{"v":1}']);
    h.live.splice(1, 1);
    h.clock.now += rerequestAfterMs;
    h.armed()[0].fn(); await h.settled('extra re-request');
    assert.deepEqual(h.answers.slice(4), [409, 200]);
    assert.deepEqual(addressed(h.sends().at(-1)), [[1, h.phone.registrationId, 'sync']], 'the unlinked device is no longer addressed');
    assert.deepEqual(h.mailbox.counts(), { pending: 0, parked: 3 }, 'one parked entry per real change, none per timer tick');
    assert.equal(h.armed().length, 1);
  } finally { await h.cleanup(); }
});

test('AC2 bounded: a missing own device whose bundle is not under the account identity sends nothing more; only the timer retries', async () => {
  const { h } = await requested();
  try {
    h.live.push(signalDevice({ aci: h.ctx.aci, deviceId: h.ctx.deviceId + 1 }));
    h.clock.now += rerequestAfterMs;
    h.armed()[0].fn(); await h.settled('re-request to a ghost-extended set');
    assert.deepEqual(h.answers, [200, 409], 'the corrected batch is never sent: no session to the ghost');
    assert.equal(h.sync.refusals()['foreign-identity'], 1);
    assert.equal(h.armed().length, 1, 'the timer, not a hot loop, retries');
    h.clock.now += rerequestAfterMs;
    h.armed()[0].fn(); await h.settled('timer retry');
    assert.deepEqual(h.answers, [200, 409], 'still nothing sent and nothing more parked');
    assert.equal(h.sync.refusals()['foreign-identity'], 2);
  } finally { await h.cleanup(); }
});
