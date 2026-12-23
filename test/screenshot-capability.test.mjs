// MSGR-33.11-DESKTOP AC3, AC4 (main side) and the capability shapes, through the production dispatcher: screenshots.status / screenshots.set
// (request and response shapes, forged and malformed refs refused whole), the locked-chat sweep over EVERY content channel against one
// seeded locked chat holding a canary body, the chats.list `locked` row and the "New message" notification. A forged non-admin group toggle
// is refused with ZERO network calls (the groups fixture counts every request). The channels are named from the registry (a renamed or
// removed one fails the sweep), and each is driven through its production boundary over the production search / chat list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { attachmentsBoundary } from '../dist/main/attachments-boundary.js';
import { linkPreviewBoundary } from '../dist/main/link-preview-boundary.js';
import { linksBoundary } from '../dist/main/links-boundary.js';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { voiceBoundary } from '../dist/main/voice-boundary.js';
import { groupsFixture } from './fixtures/groups/state.mjs';
import { alice, entrypoint, messagesFixture } from './fixtures/messages/harness.mjs';

const ALICE = 'Alice Liddell', T = 1_800_000_000_000, CANARY = 'canary-body-7f3 https://example.com/canary';
const policy = (timestamp, on) => ({ v: 1, kind: 'screenshotPolicy', timestamp, blockScreenshotters: on });
const deliverFrom = async (f, device, doc) => f.deliver([await f.frame(device, doc, { timestamp: f.h.clock.now })]);
const history = async (f) => f.h.search.transcript(await f.ref(ALICE), null).messages;
const direct = (handlers) => (channel, payload) => dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel, payload });
const refused = /capability refused/;

test('MSGR-33.11 capability shapes: screenshots.status / set answer exactly their reviewed fields; a malformed or forged ref, an extra field and a non-boolean refuse whole', async () => {
  const f = await messagesFixture();
  try {
    assert.deepEqual(Object.keys(capabilities['screenshots.status'].response), ['schemaVersion', 'found', 'kind', 'required', 'settable', 'locked', 'lockTitle', 'lockBody', 'banner', 'revision', 'shielded', 'lockedOpen', 'openNote']);
    assert.deepEqual(Object.keys(capabilities['screenshots.set'].response), ['schemaVersion', 'done', 'state', 'note']);
    const ref = await f.ref(ALICE), status = await f.call('screenshots.status', { ref, open: '' });
    assert.deepEqual(status, { schemaVersion: 1, found: true, kind: 'direct', required: false, settable: true, locked: false, lockTitle: '', lockBody: '', banner: '', revision: status.revision, shielded: false, lockedOpen: '', openNote: '' });
    assert.deepEqual(await f.call('screenshots.status', { ref: 'a'.repeat(32), open: '' }), { schemaVersion: 1, found: false, kind: '', required: false, settable: false, locked: false, lockTitle: '', lockBody: '', banner: '', revision: 0, shielded: false, lockedOpen: '', openNote: '' });
    for (const bad of [{ ref: 'nope', open: '' }, { ref: ref.toUpperCase(), open: '' }, { ref, open: '', extra: 1 }, { ref }, {}]) await assert.rejects(f.call('screenshots.status', bad), refused);
    for (const bad of [{ ref, on: 'yes' }, { ref: 'nope', on: true }, { ref }, { ref, on: true, extra: 1 }]) await assert.rejects(f.call('screenshots.set', bad), refused);
    assert.deepEqual(await f.call('screenshots.set', { ref: 'b'.repeat(32), on: true }), { schemaVersion: 1, done: false, state: 'unavailable', note: '' });
    // The dispatcher re-derives every answer: a handler answering the wrong copy or a lock without its card is refused.
    const lie = (answer) => direct({ 'screenshots.status': () => ({ schemaVersion: 1, ...answer }) });
    const base = { found: true, kind: 'direct', required: false, settable: true, locked: true, lockTitle: 'x', lockBody: 'y', banner: '', revision: 1, shielded: false, lockedOpen: '', openNote: '' };
    await assert.rejects(lie(base)('screenshots.status', { ref, open: '' }), refused);
    await assert.rejects(lie({ ...base, locked: false, lockTitle: '', lockBody: '', banner: 'anything' })('screenshots.status', { ref, open: '' }), refused);
    await assert.rejects(direct({ 'screenshots.set': () => ({ schemaVersion: 1, done: true, state: 'forbidden', note: '' }) })('screenshots.set', { ref, on: true }), refused);
  } finally { await f.cleanup(); }
});

test('MSGR-33.11 AC4: for ONE locked chat holding a canary body, every content channel answers its empty, protected or refused form; the unlocked control answers fully', async () => {
  const f = await messagesFixture();
  try {
    const a1 = f.device(alice, 1);
    await f.pairWith(a1);
    const ref = await f.ref(ALICE), own = f.h.ctx.aci;
    // The canary message arrives, is pinned by the phone, and the chat is read BEFORE the requirement applies (the control).
    f.h.clock.now += 1000;
    const at = f.h.clock.now;
    await deliverFrom(f, a1, { v: 1, kind: 'text', timestamp: at, body: CANARY });
    await f.h.phoneSends([{ v: 1, kind: 'sentSync', destinationAci: alice, timestamp: at + 1, content: { v: 1, kind: 'pin', timestamp: at + 1, targetTimestamp: at, targetAuthorAci: alice, unpin: false } }]);
    const message = (await history(f)).find((m) => m.text === CANARY);
    assert.ok(message, 'the canary is stored');
    const calls = [];
    const attachmentStub = { thumbnail: () => { calls.push('thumbnail'); return { thumb: { width: 1, height: 1, rgba: new Uint8Array(4) } }; },
      image: async () => { calls.push('image'); return { state: 'ready', view: { width: 1, height: 1, rgba: new Uint8Array(4) } }; },
      animation: async () => { calls.push('animation'); return { state: 'none', frames: null }; }, cancelAnimation: () => {}, save: async () => { calls.push('save'); return true; }, video: async () => null };
    const voiceStub = { play: () => { calls.push('play'); return { schemaVersion: 1, state: 'playing', messageRef: message.messageRef, position: 0, duration: 1, rate: 1, revision: 1 }; } };
    const opened = [];
    const previewsStub = { generate: async () => ({ state: 'none', title: '', description: '' }), cancel: () => {} };
    const handlers = Object.freeze({ ...f.handlers,
      ...attachmentsBoundary(() => attachmentStub, () => ({ revealAllowed: () => true }), f.screenshots.lockedMessage),
      ...voiceBoundary(() => voiceStub, f.screenshots.lockedRef),
      ...linkPreviewBoundary(() => previewsStub, () => f.h.search, () => f.h.chats, () => null, () => 0, f.screenshots.lockedRef),
      ...linksBoundary(() => f.h.search, () => f.h.chats, async (url) => { opened.push(url); }, () => 10_000, f.screenshots.lockedRef) });
    const call = direct(handlers);
    const sweep = async () => {
      const open = await call('messages.open', { chatRef: ref, messageRef: '' });
      const rows = []; for (let index = 0; index < open.count; index++) rows.push(await call('messages.list', { index }));
      const searched = await call('search.run', { text: 'canary', chatRef: '' });
      const results = []; for (let index = 0; index < searched.count; index++) results.push(await call('search.result', { index }));
      const pins = await call('messages.pins', { ref, index: 0 });
      const thumb = await call('attachments.thumbnail', { messageRef: message.messageRef }), image = await call('attachments.image', { messageRef: message.messageRef });
      const frames = await call('attachments.animation', { messageRef: message.messageRef, requestRef: 'c'.repeat(32), cancel: false });
      const saved = await call('attachments.save', { messageRef: message.messageRef });
      const play = await call('voice.play', { chatRef: ref, messageRef: message.messageRef }).catch((e) => ({ refused: String(e.message) }));
      const card = await call('preview.card', { chatRef: ref, messageRef: message.messageRef }).catch((e) => ({ refused: String(e.message) }));
      const url = await call('messages.openUrl', { chatRef: ref, messageRef: message.messageRef, index: 0 }).catch((e) => ({ refused: String(e.message) }));
      return { open, rows, results, pins, thumb, image, frames, saved, play, card, url };
    };
    for (const channel of ['messages.open', 'messages.list', 'search.run', 'search.result', 'messages.pins', 'attachments.thumbnail', 'attachments.image', 'attachments.animation',
      'attachments.save', 'attachments.video', 'voice.play', 'preview.card', 'messages.openUrl']) assert.ok(Object.hasOwn(capabilities, channel), `${channel} is a registered capability`);
    const control = await sweep();
    assert.equal(control.open.count, 1); assert.equal(control.rows[0].text, CANARY); assert.equal(control.results.length, 1); assert.equal(control.pins.count, 1);
    assert.equal(control.thumb.state, 'ready'); assert.equal(control.image.state, 'ready'); assert.equal(control.saved.saved, true); assert.equal(control.play.state, 'playing');
    assert.equal(control.card.refused, undefined); assert.equal(control.url.opened, true); assert.deepEqual(opened, ['https://example.com/canary']);
    // The requirement applies: the same chat now answers nothing of its content.
    calls.length = 0; opened.length = 0;
    f.h.clock.now += 1000; await deliverFrom(f, a1, policy(f.h.clock.now, true));
    assert.equal((await f.call('screenshots.status', { ref, open: '' })).locked, true);
    const locked = await sweep();
    assert.deepEqual(locked.open, { schemaVersion: 1, found: true, count: 0, focus: -1, revision: 'locked', sequence: 0 });
    assert.equal(locked.rows.length, 0); assert.equal(locked.results.length, 0, 'search.run drops the locked chat\'s results'); assert.equal(locked.pins.count, 0); assert.equal(locked.pins.found, false);
    assert.deepEqual([locked.thumb.state, locked.image.state, locked.frames.state], ['protected', 'protected', 'protected']);
    assert.equal(locked.thumb.rgba, ''); assert.equal(locked.image.rgba, ''); assert.equal(locked.frames.rgba, ''); assert.equal(locked.saved.saved, false);
    assert.match(locked.play.refused, refused); assert.match(locked.card.refused, refused); assert.match(locked.url.refused, refused);
    assert.deepEqual(calls, [], 'no stub was reached for the locked chat'); assert.deepEqual(opened, [], 'no link was opened');
    // No answer of the sweep carries the canary.
    assert.equal(JSON.stringify(locked).includes('canary'), false, 'no canary text crosses the boundary');
    // chats.list: the row says locked, shows no draft, and the revision moved.
    const row = await f.call('chats.list', { index: 0 }), found = [];
    const status = await f.call('chats.status');
    for (let index = 0; index < status.rows; index++) found.push(await f.call('chats.list', { index }));
    assert.equal(found.find((r) => r.ref === ref).locked, true); assert.equal(found.find((r) => r.ref === ref).draftPreview, '');
    assert.ok(found.filter((r) => r.ref !== ref).every((r) => r.locked === false), 'every other chat stays unlocked');
    assert.equal(row.locked === true || row.locked === false, true);
    // The peer withdraws: the lock lifts and the content returns.
    f.h.clock.now += 1000; await deliverFrom(f, a1, policy(f.h.clock.now, false));
    assert.equal((await sweep()).rows[0].text, CANARY);
    void own;
  } finally { await f.cleanup(); }
});

test('MSGR-33.11 AC4: a peer reaction in the locked chat notifies with the body exactly "New message" (OS notification and the in-window item); an unlocked chat keeps its own copy', async () => {
  const f = await messagesFixture();
  try {
    const a1 = f.device(alice, 1);
    await f.pairWith(a1);
    const ref = await f.ref(ALICE), own = f.h.ctx.aci;
    f.h.clock.now += 1000;
    const sent = f.h.clock.now;
    await f.call('messages.send', { ref, text: 'mine', quoteRef: '' }); await f.settled('sent');
    await f.reads(f.device(alice, 1)); await f.reads(f.device(alice, 2));
    const react = (at) => ({ v: 1, kind: 'reaction', timestamp: at, targetTimestamp: sent, targetAuthorAci: own, emoji: '\u{1F44D}', remove: false });
    f.notifyWindow.focused = false;
    f.h.clock.now += 1000; await deliverFrom(f, a1, react(f.h.clock.now));
    assert.deepEqual(f.osNotifications.map((n) => n.body), ['Alice Liddell liked your comment'], 'unlocked: the usual copy');
    f.h.clock.now += 1000; await deliverFrom(f, a1, policy(f.h.clock.now, true));
    f.h.clock.now += 1000; await deliverFrom(f, a1, { ...react(f.h.clock.now), emoji: '\u{2764}' });
    assert.equal(f.osNotifications.length, 2);
    assert.deepEqual(f.osNotifications[1], { title: 'Alice Liddell', body: 'New message' });
    assert.equal(JSON.stringify(f.osNotifications[1]).includes('\u{2764}'), false, 'no emoji');
    f.notifyWindow.focused = true;
    f.h.clock.now += 1000; await deliverFrom(f, a1, { ...react(f.h.clock.now), emoji: '\u{1F389}' });
    const next = await f.call('notify.next');
    assert.equal(next.found, true); assert.equal(next.body, 'New message'); assert.equal(next.title, 'Alice Liddell');
  } finally { await f.cleanup(); }
});

test('MSGR-33.11 AC3: a forged screenshots.set for a group from a member (not an admin) is forbidden with ZERO network calls and changes nothing; an admin sends ONE PATCH at the stored revision and a relay 403 reverts it with the note', async () => {
  const g = await groupsFixture();
  try {
    await g.bookClubRole('member');
    const ref = await g.ref('Book club'), before = g.relay.calls.length, requests = g.f.h.requests.length;
    const answer = await g.call('screenshots.set', { ref, on: true });
    assert.deepEqual(answer, { schemaVersion: 1, done: false, state: 'forbidden', note: 'Only admins can change this' });
    assert.equal(g.relay.calls.length, before, 'no GET and no PATCH reached the relay');
    assert.equal(g.f.h.requests.length, requests, 'no request of any kind left');
    assert.deepEqual(g.f.screenshots.state.read().groups, {});
    assert.equal((await g.call('screenshots.status', { ref, open: '' })).settable, false, 'the switch is not offered to a member');
    // Control: an admin's call is ONE PATCH at the stored revision with exactly {revision, blockScreenshotters}.
    await g.bookClubRole('admin', 3);
    const revision = g.group('44444444-4444-4444-8444-444444444444').revision;
    const ok = await g.call('screenshots.set', { ref, on: true }); await g.settled('admin set');
    assert.deepEqual(ok, { schemaVersion: 1, done: true, state: 'applied', note: '' });
    const patches = g.relay.used('PATCH');
    assert.equal(patches.length, 1); assert.deepEqual(patches[0].body, { revision, blockScreenshotters: true });
    assert.equal(g.f.screenshots.state.read().groups['44444444-4444-4444-8444-444444444444'].on, true);
    // A relay that refuses (the admin was demoted there): 403 -> forbidden with the note, nothing stored.
    g.relay.mode.patch = 'forbidden';
    const refusedAnswer = await g.call('screenshots.set', { ref, on: false });
    assert.deepEqual(refusedAnswer, { schemaVersion: 1, done: false, state: 'forbidden', note: 'Only admins can change this' });
    assert.equal(g.f.screenshots.state.read().groups['44444444-4444-4444-8444-444444444444'].on, true, 'the flag is unchanged');
  } finally { await g.cleanup(); }
});
