// MSGR-16.3-DESKTOP AC2 (renderer, accessibly): the production src/renderer/screenshot-lock.js and call-window.js verbatim over fake DOMs
// (fixtures/screenshot-policy/ui.mjs, fixtures/calls/call-window-ui.mjs) with scripted bridges. The fake DOM does no layout: it proves presence, ARIA,
// removal of kept nodes and text; the measured boxes are test/window-protection-layout.test.mjs. Every test name starts with MSGR-16.3.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadCallWindowUi } from './fixtures/calls/call-window-ui.mjs';
import { loadScreenshotUi } from './fixtures/screenshot-policy/ui.mjs';

const REF = 'a'.repeat(32), COL1 = 'b'.repeat(32), COL2 = 'c'.repeat(32);
const UNVERIFIED = 'This computer can\'t confirm screenshot blocking', WITHHELD = 'Video is hidden because this computer can\'t confirm screenshot blocking.';
const status = (extra = {}) => ({ schemaVersion: 1, found: true, kind: 'direct', required: true, settable: true, locked: false, lockTitle: '', lockBody: '', banner: '', revision: 1,
  shielded: false, lockedOpen: '', openNote: '', ...extra });
const page = (current, options) => loadScreenshotUi(async (channel, payload) => (channel === 'screenshots.status' ? (typeof current.value === 'function' ? current.value(payload) : current.value)
  : { schemaVersion: 1, done: false, state: 'unavailable', note: '' }), options);
const columnOf = (ui, ref) => ui.columns.children.find((c) => c.dataset?.ref === ref);
const notesOf = (section) => section.children.filter((c) => c.className === 'screenshot-open-note');
const logOf = (section) => section.children.find((c) => c.className === 'transcript');

test('MSGR-16.3 AC2 the lock card says the computer cannot CONFIRM blocking, with main\'s title (textContent only), and nothing is shown behind it', async () => {
  const current = { value: status({ locked: true, lockTitle: UNVERIFIED, lockBody: 'Alice only shares this chat with devices that block screenshots.' }) };
  const ui = await page(current);
  await ui.choose(REF);
  assert.equal(ui.by('screenshot-lock-card').hidden, false); assert.equal(ui.by('screenshot-lock-card').dataset.state, 'locked');
  assert.equal(ui.by('screenshot-lock-title').textContent, UNVERIFIED);
  assert.equal(ui.by('transcript').hidden, true, 'the transcript is hidden'); assert.equal(ui.by('composer').hidden, true, 'and so is the composer');
  assert.equal(ui.conversation.dataset.locked, 'true');
  const html = await readFile(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  assert.match(html, /id="screenshot-lock-card"[^>]*role="group"/); assert.match(html, /aria-labelledby="screenshot-lock-title"/);
});

test('MSGR-16.3 AC2 a locked preview column LOSES its kept transcript nodes and gets one note (role=group, aria-label = visible text = main\'s openNote); the active column is untouched', async () => {
  const current = { value: status({ required: false, lockedOpen: COL1, openNote: UNVERIFIED }) };
  const ui = await page(current);
  ui.openColumns([COL1, COL2], 3);
  await ui.choose(REF);
  const locked = columnOf(ui, COL1), other = columnOf(ui, COL2);
  assert.equal(logOf(locked).children.length, 0, 'the kept nodes are REMOVED from the DOM, not hidden');
  assert.equal(logOf(other).children.length, 3, 'the other preview column keeps its content');
  assert.equal(locked.dataset.locked, 'true'); assert.equal(other.dataset.locked, 'false'); assert.equal(ui.conversation.dataset.locked, 'false');
  const [note] = notesOf(locked);
  assert.equal(notesOf(locked).length, 1); assert.equal(notesOf(other).length, 0);
  assert.equal(note.getAttribute('role'), 'group'); assert.equal(note.getAttribute('aria-label'), UNVERIFIED); assert.equal(note.textContent, UNVERIFIED);
  assert.equal(JSON.stringify(locked.children.map((c) => c.textContent)).includes('kept'), false, 'no kept text anywhere in the column');
  await ui.tick();                                              // a repeated poll adds no second note
  assert.equal(notesOf(locked).length, 1);
});

test('MSGR-16.3 AC2 the column note is cleared when the chat leaves lockedOpen (R5 recovery); a later activation refetches because nothing was kept', async () => {
  const current = { value: status({ required: false, lockedOpen: COL1, openNote: UNVERIFIED }) };
  const ui = await page(current);
  ui.openColumns([COL1], 2);
  await ui.choose(REF);
  assert.equal(notesOf(columnOf(ui, COL1)).length, 1);
  current.value = status({ required: false, lockedOpen: '', openNote: '' });
  await ui.tick();
  assert.equal(notesOf(columnOf(ui, COL1)).length, 0); assert.equal(columnOf(ui, COL1).dataset.locked, 'false');
  assert.equal(logOf(columnOf(ui, COL1)).children.length, 0, 'the removed content does not come back from nowhere');
});

test('MSGR-16.3 AC2 a malformed lockedOpen (a non-ref token) marks nothing locked, and an answer without the fields (an older main) changes nothing', async () => {
  const ui = await page({ value: status({ required: false, lockedOpen: 'not-a-ref', openNote: UNVERIFIED }) });
  ui.openColumns([COL1], 2);
  await ui.choose(REF);
  assert.equal(columnOf(ui, COL1).dataset.locked, 'false'); assert.equal(logOf(columnOf(ui, COL1)).children.length, 2);
  const { lockedOpen: _a, openNote: _b, ...old } = status({ required: false });
  const older = await page({ value: old });
  older.openColumns([COL1], 2); await older.choose(REF);
  assert.equal(logOf(columnOf(older, COL1)).children.length, 2); assert.equal(notesOf(columnOf(older, COL1)).length, 0);
});

test('MSGR-16.3 AC2 the white cover still keys on `shielded` (the flag held AND certified), not on the always-on floor', async () => {
  const ui = await page({ value: status({ shielded: false }) });
  await ui.choose(REF); await ui.blur();
  assert.equal(ui.columns.dataset.whiteout, 'off', 'a blurred window with nothing shielded gets no cover');
  const on = await page({ value: status({ shielded: true }) });
  await on.choose(REF); await on.blur();
  assert.equal(on.columns.dataset.whiteout, 'on');
});

// ---- the call window
const callStatus = (extra = {}) => ({ schemaVersion: 1, state: 'in-call', reason: '', incoming: false, muted: false, ringback: false, revision: 3, video: true, camera: 'off', remoteVideo: false,
  cameraRef: '', window: 'shown', withheld: false, withheldNote: '', ...extra });
const peerView = { schemaVersion: 1, state: 'none', width: 0, height: 0, rgba: '', found: true, name: 'Alice', about: '', members: 0, sharedName: '', username: '', allowsShots: false, revision: 1 };

test('MSGR-16.3 AC2 the call window writes main\'s withheldNote into a role=status line and clears it when the video is no longer withheld; the poll alone moves it (no call revision)', async () => {
  const answers = { status: callStatus({ withheld: true, withheldNote: WITHHELD }) };
  const ui = await loadCallWindowUi({ invoke: async (channel) => (channel === 'call.status' ? answers.status : channel === 'call.peer' ? peerView : { schemaVersion: 1, done: true }) });
  const note = ui.by('call-withheld');
  assert.ok(note, 'the element exists in the shipped markup');
  assert.equal(note.getAttribute('role'), 'status'); assert.equal(note.textContent, WITHHELD); assert.equal(note.hidden, false);
  answers.status = callStatus({ withheld: false, withheldNote: '' });                 // same revision and state: only the poll can notice
  await ui.tick();
  assert.equal(note.textContent, ''); assert.equal(note.hidden, true);
  answers.status = callStatus({ withheld: true, withheldNote: WITHHELD });
  await ui.tick();
  assert.equal(note.textContent, WITHHELD);
});
