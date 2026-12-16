// MSGR-15.14-DESKTOP: the call-device service (src/main/call-devices.ts) over fake ports only (fixtures/call-devices/harness.mjs): what is
// listed and when, the sealed per-computer preference, the explicit fallback when a chosen device is gone, and the bound call.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { callCopy, callRecordFormat, resolveSelection, digestOf, watcherIdleMs } from '../dist/main/call-devices.js';
import { device, harness, relaunch, standard, within } from './fixtures/call-devices/harness.mjs';

const ref = /^[0-9a-f]{32}$/;

test('MSGR-15.14 nothing is listed and no host is opened before the user asks for a kind', async () => {
  const h = harness();
  const view = await h.service.status(-1);
  assert.deepEqual([view.microphoneState, view.speakerState, view.cameraState], ['unasked', 'unasked', 'unasked']);
  assert.deepEqual([view.microphones, view.speakers, view.cameras, view.notice], [0, 0, 0, '']);
  assert.deepEqual([h.asks, h.listings.length, h.service.device('microphone', 0).found], [[], 0, false]);
});

test('MSGR-15.14 AC1 a granted ask lists exactly that kind\'s permitted devices as opaque refs with bounded labels and no aliases', async () => {
  const present = standard();
  present.microphone = [device('default', 'Default'), device('communications', 'Communications'), device('raw-mic-a', 'Desk\u0000 micro\u0007phone ' + 'x'.repeat(200)),
    device('raw-mic-b', 'Headset microphone')];
  const h = harness({ present });
  assert.equal(await h.open('microphone'), 'ready');
  const rows = await h.rows('microphone');
  assert.equal(rows.length, 2, 'the default and communications aliases are not devices');
  for (const row of rows) { assert.match(row.ref, ref); assert.ok(row.label.length <= 96); assert.doesNotMatch(row.label, /[\u0000-\u001f]/); }
  assert.match(rows[0].label, /^Desk microphone x+$/);
  assert.deepEqual(h.asks, ['microphone']);
  assert.deepEqual(h.listings.map((l) => l.kind), ['microphone'], 'only the asked kind opened a host');
  assert.equal((await h.service.status(-1)).speakerState, 'unasked');
  assert.ok(!JSON.stringify([rows, await h.service.status(-1)]).includes('raw-mic'), 'no raw device id leaves the service');
});

test('MSGR-15.14 AC2 a denied permission is the denied state with main\'s copy, lists nothing and opens no host', async () => {
  const h = harness();
  h.state.os.camera = false;
  assert.equal(await h.open('camera'), 'denied');
  const view = await h.service.status(-1);
  assert.deepEqual([view.cameraState, view.cameras, view.notice], ['denied', 0, callCopy.denied('camera')]);
  assert.equal(h.listings.length, 0, 'a denied kind never opens its listing host');
  assert.equal(h.service.device('camera', 0).found, false);
});

test('MSGR-15.14 AC2 a denial is distinct from a host that could not list and from an ask that could not be made', async () => {
  const h = harness();
  h.state.hostFailure.microphone = 'denied'; h.state.hostFailure.speaker = 'failed';
  assert.equal(await h.open('microphone'), 'denied');
  assert.equal(await h.open('speaker'), 'unavailable');
  assert.equal((await h.service.status(-1)).notice, callCopy.denied('microphone'), 'the first kind with something to say');
  h.state.askError = true;
  assert.equal(await h.open('camera'), 'unavailable', 'a consent that could not be asked is not a denial');
  assert.equal(callCopy.unavailable('camera'), 'Could not list cameras.');
});

test('MSGR-15.14 AC1 the explicit choice is sealed as one per-computer record of label digests and a relaunch restores it', async () => {
  const h = harness();
  await h.open('microphone');
  const view = await h.pick('microphone', 1);
  assert.equal(view.microphone, 1);
  assert.equal(h.writes.length, 1);
  const [{ namespace, id, value }] = h.writes;
  assert.deepEqual([namespace, id, Object.keys(value)], ['inbox', 'call-devices', ['format', 'salt', 'microphone', 'speaker', 'camera']]);
  assert.equal(value.format, callRecordFormat);
  assert.match(value.salt, /^[0-9a-f]{32}$/);
  assert.equal(value.microphone, digestOf(value.salt, 'microphone', 'Headset microphone'));
  assert.deepEqual([value.speaker, value.camera], ['', '']);
  assert.ok(!JSON.stringify(value).includes('Headset') && !JSON.stringify(value).includes('raw-mic'), 'neither a label nor a device id is stored');
  const again = relaunch(h);
  const first = (await h.rows('microphone')).map((r) => r.ref);
  await again.open('microphone');
  assert.equal((await again.service.status(-1)).microphone, 1, 'the same device is selected after the refs changed');
  assert.notDeepEqual((await again.rows('microphone')).map((r) => r.ref), first);
  assert.equal((await again.rows('microphone'))[1].selected, true);
});

test('MSGR-15.14 AC1 choosing System default stores the empty preference, and nothing is chosen unless asked', async () => {
  const h = harness();
  await h.open('speaker');
  assert.equal((await h.service.status(-1)).speaker, -1);
  assert.equal(h.writes.length, 0, 'listing alone never writes a preference');
  await h.pick('speaker', 0);
  await h.pick('speaker', null);
  assert.equal(h.writes.at(-1).value.speaker, '');
  assert.equal((await h.service.status(-1)).speaker, -1);
  assert.equal(h.service.device('speaker', 0).selected, false);
});

test('MSGR-15.14 the preference has no sender: it is wiped with the store and a closed store reads as System default', async () => {
  const h = harness();
  await h.open('camera'); await h.pick('camera', 0);
  assert.deepEqual(Object.keys(h.ports).sort(), ['acquire', 'allowed', 'ask', 'list', 'store', 'timer'], 'no sender, outbox or account-sync port exists');
  h.state.store = false;
  assert.equal((await h.service.status(-1)).camera, -1, 'a closed store: no preference, System default');
  const before = h.writes.length;
  assert.equal((await h.service.choose('camera', h.service.device('camera', 1).ref)).camera, -1);
  assert.equal(h.writes.length, before, 'nothing is written while the store is closed');
  h.data.clear(); h.state.store = true;
  assert.equal((await h.service.status(-1)).camera, -1, 'the wiped store is System default again');
});

test('MSGR-15.14 an off-schema record fails closed: it reads as System default and is never overwritten', async () => {
  for (const bad of [{ format: 'msgr-call-devices/1', salt: 'a'.repeat(32), microphone: 'zz', speaker: '', camera: '' },
    { format: 'msgr-call-devices/0', salt: 'a'.repeat(32), microphone: '', speaker: '', camera: '' },
    { salt: 'a'.repeat(32), format: 'msgr-call-devices/1', microphone: '', speaker: '', camera: '' }, 'text', { format: 'msgr-call-devices/1' }]) {
    const data = new Map([['inbox/call-devices', structuredClone(bad)]]);
    const h = harness({ data });
    await h.open('microphone');
    assert.equal((await h.service.status(-1)).microphone, -1);
    await h.service.choose('microphone', h.service.device('microphone', 0).ref);
    assert.deepEqual(data.get('inbox/call-devices'), bad, 'the stored bytes are unchanged');
    assert.equal(h.writes.length, 0);
  }
});

test('MSGR-15.14 AC1 an unplugged speaker falls back to System default with a notice, and replugging restores the choice', async () => {
  const h = harness();
  await h.open('speaker'); await h.pick('speaker', 1);
  const stored = structuredClone(h.writes.at(-1).value);
  const kept = h.state.present.speaker;
  h.change('speaker', [kept[0]]);
  const view = await h.service.status(-1);
  assert.deepEqual([view.speaker, view.speakers, view.notice], [-1, 1, callCopy.gone('speaker')]);
  assert.match(view.notice, /System default speaker/);
  assert.deepEqual(h.data.get('inbox/call-devices'), stored, 'the stored preference stays as it is');
  assert.equal(h.writes.length, 1);
  h.change('speaker', kept);
  const back = await h.service.status(-1);
  assert.deepEqual([back.speaker, back.notice], [1, '']);
});

test('MSGR-15.14 AC1 AC2 an unplugged microphone or camera falls back to OFF, never to another capture device', async () => {
  for (const [kind, gone, other] of [['microphone', 1, 0], ['camera', 0, 1]]) {
    const h = harness();
    await h.open(kind); await h.pick(kind, gone);
    const list = h.state.present[kind];
    h.change(kind, [list[other]]);
    const view = await h.service.status(-1);
    assert.equal(view[kind], -2, `${kind}: the explicit fallback is OFF`);
    assert.equal(view.notice, callCopy.gone(kind));
    assert.match(view.notice, new RegExp(`${kind[0].toUpperCase()}${kind.slice(1)} is off until you choose one\\.`));
    assert.equal(h.service.device(kind, 0).selected, false, 'the remaining device is not selected');
    const events = [];
    const call = await h.service.forCall({ ready: () => events.push('ready'), failed: (s) => events.push(s) });
    assert.equal(h.acquisitions.at(-1).selection[kind], null, `${kind}: the call asks for no capture device`);
    call.dispose();
    h.change(kind, list);
    assert.equal((await h.service.status(-1))[kind], gone, 'replugging the same device restores it');
  }
  assert.equal(callCopy.gone('microphone'), 'Your chosen microphone was unplugged. Microphone is off until you choose one.');
});

test('MSGR-15.14 AC2 two devices with the chosen label are unmatched: OFF for capture, System default for the speaker, never the first match', async () => {
  const twin = [device('raw-mic-a', 'USB microphone'), device('raw-mic-b', 'Desk microphone')];
  const h = harness({ present: { ...standard(), microphone: twin, speaker: [device('s1', 'USB speakers'), device('s2', 'Other')] } });
  await h.open('microphone'); await h.open('speaker');
  await h.pick('microphone', 0); await h.pick('speaker', 0);
  h.change('microphone', [device('raw-mic-a', 'USB microphone'), device('raw-mic-c', 'USB microphone')]);
  h.change('speaker', [device('s1', 'USB speakers'), device('s3', 'USB speakers')]);
  const view = await h.service.status(-1);
  assert.deepEqual([view.microphone, view.speaker], [-2, -1]);
  assert.equal(view.notice, callCopy.ambiguous('microphone'));
  const selection = resolveSelection('microphone', h.data.get('inbox/call-devices').microphone, [device('a', 'USB microphone'), device('b', 'USB microphone')], h.data.get('inbox/call-devices').salt);
  assert.deepEqual([selection.index, selection.id], [-2, null]);
});

test('MSGR-15.14 AC1 a call uses exactly the chosen microphone, speaker and camera, and a device change mid-call never re-acquires', async () => {
  const h = harness();
  for (const kind of ['microphone', 'speaker', 'camera']) { await h.open(kind); await h.pick(kind, 1); }
  const outcomes = [];
  const call = await h.service.forCall({ ready: () => outcomes.push('ready'), failed: (state) => outcomes.push(state) });
  assert.equal(h.acquisitions.length, 1);
  assert.deepEqual(h.acquisitions[0].selection, { microphone: 'raw-mic-b', speaker: 'raw-spk-b', camera: 'raw-cam-b' });
  assert.equal(await h.service.forCall({ ready() {}, failed() {} }), null, 'one call at a time');
  h.acquisitions[0].events.ready();
  h.change('microphone', [h.state.present.microphone[0]]);
  h.change('camera', []);
  assert.equal(h.acquisitions.length, 1, 'a device change never acquires again');
  h.acquisitions[0].events.failed('device');
  assert.deepEqual(outcomes, ['ready', 'device']);
  assert.equal(h.acquisitions.length, 1);
  assert.notEqual(await h.service.forCall({ ready() {}, failed() {} }), null, 'a finished call frees the seam');
  call.dispose();
});

test('MSGR-15.14 AC1 after a relaunch a call acquires exactly the stored microphone, speaker and camera without the Settings lists being opened', async () => {
  const h = harness();
  for (const kind of ['microphone', 'speaker', 'camera']) { await h.open(kind); await h.pick(kind, 1); }
  const again = relaunch(h);
  const call = await within(again.service.forCall({ ready() {}, failed() {} }), 'the relaunched call acquires');
  assert.notEqual(call, null);
  assert.deepEqual(again.acquisitions[0].selection, { microphone: 'raw-mic-b', speaker: 'raw-spk-b', camera: 'raw-cam-b' });
  assert.deepEqual(again.asks, [], 'a call asks no consent of its own');
  assert.ok(again.listings.every((l) => l.signal.aborted), 'each one-shot enumeration host is closed at its first answer');
  const view = await again.service.status(-1);
  assert.deepEqual([view.microphoneState, view.speakerState, view.cameraState, view.microphones], ['unasked', 'unasked', 'unasked', 0],
    'the Settings view lists nothing on its own');
  call.dispose();
});

test('MSGR-15.14 AC1 after a hide the stored choice still reaches the call, and a stored device that is absent falls back', async () => {
  const h = harness();
  await h.open('microphone'); await h.pick('microphone', 1);
  await h.open('speaker'); await h.pick('speaker', 1);
  h.state.allowed = false; h.service.protect(); h.state.allowed = true; h.service.revalidate();
  assert.equal((await h.service.status(-1)).microphoneState, 'unasked');
  const call = await within(h.service.forCall({ ready() {}, failed() {} }), 'the call after a hide acquires');
  assert.deepEqual(h.acquisitions.at(-1).selection, { microphone: 'raw-mic-b', speaker: 'raw-spk-b', camera: '' }, 'the stored record keeps the camera at its System default');
  call.dispose();
  const again = relaunch(h);
  again.state.present.microphone = [h.state.present.microphone[0]];
  again.state.hostFailure.speaker = 'failed';
  await within(again.service.forCall({ ready() {}, failed() {} }), 'the call with absent devices acquires');
  assert.deepEqual(again.acquisitions[0].selection, { microphone: null, speaker: '', camera: '' },
    'an unplugged microphone is OFF, never the remaining one; a speaker that could not be listed is the System default');
});

test('MSGR-15.14 a call\'s enumeration is bounded by its timer and dropped by a protect', async () => {
  const h = harness();
  await h.open('camera'); await h.pick('camera', 0);
  const again = relaunch(h);
  again.state.silent.camera = true;
  const slow = again.service.forCall({ ready() {}, failed() {} });
  assert.equal(await again.service.forCall({ ready() {}, failed() {} }), null, 'one call at a time while the first resolves');
  const bound = again.timers.filter((t) => !t.cancelled).at(-1);
  bound.fn();
  await within(slow, 'the bounded call acquires');
  assert.deepEqual(again.acquisitions[0].selection, { microphone: '', speaker: '', camera: null }, 'no answer in time: the camera is OFF');
  again.acquisitions[0].dispose();
  const third = relaunch(h);
  third.state.silent.camera = true;
  const dropped = third.service.forCall({ ready() {}, failed() {} });
  third.state.allowed = false; third.service.protect();
  assert.equal(await within(dropped, 'the protected call settles'), null);
  assert.equal(third.acquisitions.length, 0, 'nothing is acquired once protected');
  assert.ok(third.listings.every((l) => l.signal.aborted), 'the enumeration host is closed');
});

test('MSGR-15.14 a kind never allowed is off for a call and System default is resolved only when it is acquired', async () => {
  const h = harness();
  const call = await h.service.forCall({ ready() {}, failed() {} });
  assert.deepEqual(h.acquisitions[0].selection, { microphone: null, speaker: '', camera: null });
  call.dispose();
  assert.equal(h.acquisitions[0].disposed, true);
  await h.open('microphone');
  (await h.service.forCall({ ready() {}, failed() {} })).dispose();
  assert.deepEqual(h.acquisitions[1].selection, { microphone: null, speaker: '', camera: null }, 'listed but never chosen: still OFF, as when not listed');
  await h.pick('microphone', null);
  (await h.service.forCall({ ready() {}, failed() {} })).dispose();
  assert.deepEqual(h.acquisitions[2].selection, { microphone: '', speaker: '', camera: '' },
    'a stored record: an explicit System default resolves in the host (the camera, left at it, reads the same)');
});

test('MSGR-15.14 review: an explicit System default reaches a call the same after a relaunch as during the launch it was chosen in', async () => {
  const h = harness();
  await h.open('microphone'); await h.pick('microphone', null);
  const again = relaunch(h);
  const call = await within(again.service.forCall({ ready() {}, failed() {} }), 'the relaunched call acquires');
  assert.deepEqual(again.acquisitions[0].selection, { microphone: '', speaker: '', camera: '' }, 'not listed now: the stored System default, not OFF');
  call.dispose();
});

test('MSGR-15.14 review: a listing host nobody reads any more (Settings left, page hidden) is closed after watcherIdleMs', async () => {
  const h = harness();
  await h.open('microphone'); await h.open('camera');
  const watchers = h.listings.filter((l) => !l.signal.aborted);
  assert.equal(watchers.length, 2);
  const idle = () => h.timers.filter((t) => t.ms === watcherIdleMs && !t.cancelled);
  assert.equal(idle().length, 1, 'one idle timer while hosts are open');
  const first = idle()[0];
  await h.service.status(-1);
  assert.equal(first.cancelled, true, 'a read re-arms it');
  assert.equal(idle().length, 1);
  idle()[0].fn();
  assert.ok(watchers.every((l) => l.signal.aborted), 'every listing host is closed');
  const fired = h.timers.length;
  const view = await h.service.status(-1);
  assert.deepEqual([view.microphoneState, view.cameraState, view.microphones], ['unasked', 'unasked', 0]);
  assert.equal(h.timers.slice(fired).filter((t) => t.ms === watcherIdleMs).length, 0, 'no idle timer while no host is open');
});

test('MSGR-15.14 hiding, locking or unlinking disposes every host and the call; protection lifting asks nothing on its own', async () => {
  const h = harness();
  await h.open('microphone'); await h.open('camera');
  const call = await h.service.forCall({ ready() {}, failed() {} });
  const watchers = h.listings.slice();
  h.state.allowed = false;
  h.service.protect();
  assert.ok(watchers.every((l) => l.signal.aborted), 'every listing host is disposed');
  assert.equal(h.acquisitions[0].disposed, true);
  const view = await h.service.status(-1);
  assert.deepEqual([view.microphoneState, view.speakerState, view.cameraState, view.microphones, view.cameras], ['protected', 'protected', 'protected', 0, 0]);
  assert.equal(await h.open('microphone'), 'protected');
  assert.equal(h.asks.length, 2, 'no consent is asked while protected');
  assert.equal(await h.service.forCall({ ready() {}, failed() {} }), null);
  h.state.allowed = true; h.service.revalidate();
  assert.equal((await h.service.status(-1)).microphoneState, 'unasked');
  assert.equal(h.listings.length, watchers.length, 'nothing is re-listed until the user asks again');
  call.dispose();
});

test('MSGR-15.14 the long-poll returns on a change at once and on its own timer unchanged; an explicit protect is a different answer', async () => {
  const h = harness();
  const first = await h.service.status(-1);
  const waiting = h.service.status(first.revision);
  assert.equal(h.timers.length, 1);
  await h.open('microphone');
  const moved = await waiting;
  assert.ok(moved.revision > first.revision && moved.microphoneState === 'ready', 'a change resolves the poll');
  assert.equal(h.timers[0].cancelled, true, 'its timer is cancelled');
  const quiet = h.service.status(moved.revision);
  h.expire();
  const expired = await quiet;
  assert.deepEqual([expired.revision, expired.microphoneState], [moved.revision, 'ready'], 'expiry returns the unchanged view');
  const guarded = h.service.status(expired.revision);
  h.state.allowed = false;
  h.service.protect();
  assert.equal((await guarded).microphoneState, 'protected');
});

test('MSGR-11.257 N2 digests: listing every row of a kind costs one digest per device, not one per device per row', async () => {
  const present = standard();
  present.microphone = Array.from({ length: 32 }, (_, index) => device(`raw-mic-${index}`, `Microphone ${index}`));
  const h = harness({ present });
  await h.open('microphone');
  await h.pick('microphone', 5);
  h.change('microphone', present.microphone.map((entry) => ({ ...entry }))); // a device-change report: a new list, so nothing is cached yet
  const real = crypto.createHash;
  let digests = 0;
  crypto.createHash = (algorithm, ...rest) => { if (algorithm === 'sha256') digests++; return real.call(crypto, algorithm, ...rest); };
  syncBuiltinESMExports(); // the service's named `createHash` import now reads the counting wrapper
  let rows;
  try { rows = Array.from({ length: 32 }, (_, index) => h.service.device('microphone', index)); } finally { crypto.createHash = real; syncBuiltinESMExports(); }
  assert.ok(digests > 0, 'the counter saw the service hash (the wrapper reached its import)');
  assert.ok(digests <= 32, `32 rows cost at most 32 digests, not ${digests}`);
  assert.deepEqual(rows.flatMap((row, index) => (row.selected ? [index] : [])), [5], 'exactly the chosen row is selected');
  assert.ok(rows.every((row, index) => row.found && row.label === `Microphone ${index}`));
});
