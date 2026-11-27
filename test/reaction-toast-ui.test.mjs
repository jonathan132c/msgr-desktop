// MSGR-19.6-DESKTOP AC3 as a driven UI flow: the production renderer (chats.js, search.js, multichat.js, toasts.js) over the
// production dispatcher and the real message path (fixtures/toasts/toasts-ui.mjs). Mara (another account, real libsignal)
// reacts to a text this account sent her; reaction-notify.ts (composed as main.ts composes it) decides the surface from the
// window focus seam, and toasts.js takes the in-window item over notify.next. Nothing is injected into the renderer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { names, toastFixture, titles, bodyOf } from './fixtures/toasts/toasts-ui.mjs';

const use = async (run) => { const f = await toastFixture(); try { await run(f); } finally { await f.cleanup(); } };
const reactionDoc = (timestamp, targetTimestamp, targetAuthorAci, emoji) => ({ v: 1, kind: 'reaction', timestamp, targetTimestamp, targetAuthorAci, emoji, remove: false });
const marasNote = Object.freeze({ title: names.mara, body: `${names.mara} liked your comment` });

/** Mara writes first (her session to this computer), then this account sends her a text she reads; its timestamp. */
async function textToMara(f, v) {
  await v.open('mara');
  await f.receive('mara', 'hello from Mara');
  f.h.clock.now += 1000;
  const T = f.h.clock.now, answer = await f.call('messages.send', { ref: v.row(names.mara).dataset.ref, text: 'my text for Mara', quoteRef: '' });
  assert.equal(answer.sent, true, 'fixture: the text was sent');
  await f.settled('sent to Mara'); await f.reads(f.peer('mara'));
  return T;
}
/** Mara reacts to `T`; then one toast poll period (in front, the renderer takes the in-window feed once a second). */
async function maraReacts(f, v, T, { inFront = true } = {}) {
  f.h.clock.now += 1000;
  await f.deliver([await f.frame(f.peer('mara'), reactionDoc(f.h.clock.now, T, f.h.ctx.aci, '👍'))]);
  const region = v.by('toasts'), before = Number(region.dataset.reactionTakes ?? 0);
  await v.idle(); await v.poll();
  if (inFront) await v.until(() => Number(region.dataset.reactionTakes ?? 0) > before, 'the in-window reaction feed was read');
  await v.idle();
}

test('AC3 focused on ANOTHER chat: Mara\'s reaction raises the in-window toast with the same title and body as the OS notification would carry', () => use(async (f) => {
  const v = await f.load(); const T = await textToMara(f, v);
  await v.open('union'); for (const card of v.cards()) card.children[1].click();
  f.notifyWindow.focused = true;
  await maraReacts(f, v, T);
  const card = v.card('mara');
  assert.ok(card, 'a toast for Mara\'s chat');
  assert.deepEqual(titles(v), [marasNote.title], 'name line = the reactor');
  assert.equal(bodyOf(card), marasNote.body, 'message line = "<name> liked your comment"');
  assert.equal(card.dataset.toastKind, 'reaction');
  assert.equal(card.dataset.toastChat, v.row(names.mara).dataset.ref);
  assert.deepEqual(f.osNotifications, [], 'focused: no OS notification');
}));

test('AC3 boundary: the same reaction while Mara\'s chat IS the active column raises no toast (the reaction chip is on screen)', () => use(async (f) => {
  const v = await f.load(); const T = await textToMara(f, v);
  f.notifyWindow.focused = true;
  await maraReacts(f, v, T);
  assert.equal(v.cards().length, 0, 'no card for the chat on screen');
  assert.deepEqual(f.osNotifications, [], 'and no OS notification');
  assert.deepEqual(await f.call('notify.next', {}), { schemaVersion: 1, found: false, ref: '', title: '', body: '' }, 'the item was consumed, not left to replay');
}));

test('AC3 single surface: a reaction that went to the OS while the window was unfocused is never replayed as a toast on focus return', () => use(async (f) => {
  const v = await f.load(); const T = await textToMara(f, v);
  await v.open('union'); for (const card of v.cards()) card.children[1].click();
  v.setFocus(false); f.notifyWindow.focused = false;
  await maraReacts(f, v, T, { inFront: false });
  assert.deepEqual(f.osNotifications, [marasNote], 'one OS notification with the AC1 title and body');
  v.setFocus(true); f.notifyWindow.focused = true;
  const region = v.by('toasts'), before = Number(region.dataset.reactionTakes ?? 0);
  await v.idle(); await v.poll();
  await v.until(() => Number(region.dataset.reactionTakes ?? 0) > before, 'the feed was read after focus returned'); await v.idle();
  assert.equal(v.cards().length, 0, 'no toast replays it');
}));
