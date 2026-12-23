// MSGR-11.287-DESKTOP (review nits of MSGR-14.14): each nit through its production path.
//   N1  view-once.ts purge(): an off-schema consume record reads as consumed, and now its ciphertext is deleted too (the record is never
//       written); a failed delete is still retried by the next sweep (viewOnce harness: real store, attachment path, dispatcher).
//   N2  viewOnce.open (it consumes the item) leaves the preload only over view-once:trusted-open, after the user's own trusted Open /
//       Try again click, and main answers that route only for the current, focused workspace window. The SHIPPED src/preload/preload.cjs
//       runs in a vm over fake electron / document objects; main is voice-record-boundary.ts bindWorkspaceCapabilities; the renderer
//       clause runs the production view-once.js through the shipped preload to the real dispatcher.
//   N3  view-once.js inspect(): a failed viewOnce.status call says so (state failed, the existing sentence, no Try again).
// Every wait is a named signal (a dialog step, settled()); the gesture window is read on a stubbed Date inside the preload's vm context.
// The new export is read from a dynamic import namespace, so a pre-fix base fails on the assertions, not on an import error
// (the retained red run: fixtures/view-once/retained/msgr-11-287-prefix-red.log, fixtures/view-once/prefix-red-msgr-11-287.mjs <base>).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { dispatchCapability } from '../dist/main/security.js';
import { bindWorkspaceCapabilities, createVoiceRecordConsent } from '../dist/main/voice-record-boundary.js';
import { pngFixture, pngPixel, pngSize } from './fixtures/attachments/exif-fixtures.mjs';
import { loadSearchUi } from './fixtures/search/search-ui.mjs';
import { viewOnceFixture } from './fixtures/view-once/harness.mjs';

const { viewOnceNote = () => '' } = await import('../dist/main/view-once-security.js').catch(() => ({}));
const refused = (promise, name) => assert.rejects(promise, /capability refused/, name);
const route = 'view-once:trusted-open';
const ALICE = 'Alice Liddell';
const failedNote = "Couldn't show the item. Open it again to retry.";

// ---- N1 ------------------------------------------------------------------------------------------------------------------------------

const bogus = { format: 'msgr-view-once/9', consumedAt: 'yesterday', purged: 'no' };
const spent = async (v, ref) => { assert.equal(await v.blob(ref), undefined, 'the ciphertext is gone'); assert.equal(v.record(ref).files[0].stored, false); assert.equal(v.thumbRecord(ref) ?? null, null); };

test('MSGR-11.287 N1a an off-schema consume record reads as consumed and its ciphertext is deleted after one status; the record is never overwritten', async () => {
  const v = await viewOnceFixture();
  try {
    const ref = await v.receiveViewOnce(pngFixture());
    assert.ok(await v.blob(ref), 'the item arrived stored');
    await v.h.store().put('inbox', `view-once/${ref}`, bogus);
    assert.deepEqual(await v.status(ref), { schemaVersion: 1, state: 'consumed', note: viewOnceNote('consumed') });
    await v.viewOnce.settled();
    await spent(v, ref);
    assert.deepEqual(v.consumeRecord(ref), bogus, 'the record is exactly as it was');
  } finally { await v.cleanup(); }
});

test('MSGR-11.287 N1b once spent, later statuses make no write and move no revision (regression)', async () => {
  const v = await viewOnceFixture();
  try {
    const ref = await v.receiveViewOnce(pngFixture());
    await v.h.store().put('inbox', `view-once/${ref}`, bogus);
    await v.status(ref); await v.viewOnce.settled();
    const revision = v.attachments.revision([ref]), record = JSON.stringify(v.record(ref)), writes = () => v.log.filter((e) => e.kind !== 'read-blob').length, before = writes();
    for (let i = 0; i < 2; i++) { assert.equal((await v.status(ref)).state, 'consumed'); await v.viewOnce.settled(); }
    assert.deepEqual([v.attachments.revision([ref]), JSON.stringify(v.record(ref)), writes()], [revision, record, before], 'no repeated spend, no repaint churn');
    assert.deepEqual(v.consumeRecord(ref), bogus);
  } finally { await v.cleanup(); }
});

test('MSGR-11.287 N1c a failed ciphertext delete leaves the file and the NEXT status removes it (a failed delete is retried, not skipped forever)', async () => {
  const v = await viewOnceFixture();
  try {
    const ref = await v.receiveViewOnce(pngFixture());
    await v.h.store().put('inbox', `view-once/${ref}`, bogus);
    v.writeHooks.delete = async () => { throw new Error('fixture: the delete failed'); };
    assert.equal((await v.status(ref)).state, 'consumed'); await v.viewOnce.settled();
    assert.ok(await v.blob(ref), 'the failed delete left the ciphertext');
    delete v.writeHooks.delete;
    assert.equal((await v.status(ref)).state, 'consumed'); await v.viewOnce.settled();
    await spent(v, ref);
    assert.deepEqual(v.consumeRecord(ref), bogus);
  } finally { await v.cleanup(); }
});

// ---- N2: the preload ------------------------------------------------------------------------------------------------------------------

/** The shipped preload in a vm over fake electron / document objects; `byId` answers getElementById (default: one #transcript), `invoke` is ipcRenderer.invoke. */
async function loadPreload({ byId, invoke } = {}) {
  const listeners = new Map(), calls = [], clock = { t: 10_000 };
  const transcript = { id: 'transcript', dataset: {}, parentNode: null };
  const document = { addEventListener: (type, listener) => listeners.set(type, listener), getElementById: byId ?? ((id) => (id === 'transcript' ? transcript : null)) };
  let bridge;
  const electron = { contextBridge: { exposeInMainWorld: (_name, value) => { bridge = value; } },
    ipcRenderer: { invoke: invoke ?? (async (channel, payload) => { calls.push([channel, payload]); return { schemaVersion: 1, state: 'none' }; }) } };
  runInNewContext(await readFile(new URL('../src/preload/preload.cjs', import.meta.url), 'utf8'), { require: () => electron, document, Event, Date: { now: () => clock.t } });
  return { bridge, calls, clock, transcript, listeners, click: (target, isTrusted = true) => listeners.get('click')({ isTrusted, target }),
    open: (ref) => bridge.invoke('viewOnce.open', { messageRef: ref }) };
}
/** A message node under `parent` with an Open button inside its tile, as search.js renders one. */
const tileIn = (parent, ref, kind = 'viewOnce') => {
  const message = { parentNode: parent, dataset: { kind, messageRef: ref } }, box = { parentNode: message, dataset: {} };
  return { message, button: { parentNode: box, dataset: { action: 'open' } } };
};
const ref1 = 'a'.repeat(32), ref2 = 'b'.repeat(32);

test('MSGR-11.287 N2a with no gesture, viewOnce.open and the private route name are refused and nothing reaches ipcRenderer', async () => {
  const p = await loadPreload();
  await refused(p.open(ref1), 'no click at all');
  await refused(p.bridge.invoke(route, { messageRef: ref1 }), 'the private route by name');
  assert.deepEqual(p.calls, []);
  await p.bridge.invoke('viewOnce.status', { messageRef: ref1 });
  assert.deepEqual(p.calls, [['viewOnce.status', { messageRef: ref1 }]], 'viewOnce.status stays an ordinary bridge call');
});

test('MSGR-11.287 N2b a trusted Open click admits exactly ONE ask for that message; every other click, ref and moment is refused', async () => {
  const p = await loadPreload();
  const { button } = tileIn(p.transcript, ref1);
  p.click(button, false);
  await refused(p.open(ref1), 'an untrusted click');
  p.click(tileIn({ parentNode: null, dataset: {} }, ref1).button);
  await refused(p.open(ref1), 'a tile outside #transcript (a preview column)');
  p.click(tileIn(p.transcript, ref1, 'text').button);
  await refused(p.open(ref1), 'a message that is not a view-once one');
  p.click(tileIn(p.transcript, 'not-a-ref').button);
  await refused(p.open('not-a-ref'), 'a malformed ref');
  p.click({ parentNode: p.transcript, dataset: { action: 'save' } });
  await refused(p.open(ref1), 'another button');
  p.click(button);
  await refused(p.open(ref2), 'a different message ref');
  assert.deepEqual(p.calls, []);
  p.click(button);
  assert.deepEqual(await p.open(ref1), { schemaVersion: 1, state: 'none' });
  assert.deepEqual(p.calls, [[route, { messageRef: ref1 }]], 'exactly one private-route call');
  await refused(p.open(ref1), 'one click, one ask: the gesture was consumed by the first ask');
  p.click(button); p.clock.t += 1000;
  await refused(p.open(ref1), 'a gesture a second old has expired (window expiry, apart from the consumed case above)');
  p.click(button); p.clock.t += 999;
  await p.open(ref1);
  assert.equal(p.calls.length, 2, 'a gesture inside the window is admitted');
});

test('MSGR-11.287 N2c a trusted Try again click admits only the item last admitted, and no other ref', async () => {
  const p = await loadPreload();
  const retry = { id: 'view-once-retry', dataset: {} };
  p.click(retry);
  await refused(p.open(ref1), 'Try again before anything was admitted');
  p.click(tileIn(p.transcript, ref1).button); await p.open(ref1);
  p.click(retry, false);
  await refused(p.open(ref1), 'an untrusted Try again click');
  p.click(retry);
  await refused(p.open(ref2), 'Try again cannot name another item');
  p.click(retry);
  await p.open(ref1);
  p.click(retry);
  await p.open(ref1);
  assert.deepEqual(p.calls, [[route, { messageRef: ref1 }], [route, { messageRef: ref1 }], [route, { messageRef: ref1 }]]);
  await refused(p.open(ref1), 'one click, one ask');
});

// ---- N2: main -------------------------------------------------------------------------------------------------------------------------

test('MSGR-11.287 N2d main binds viewOnce.open only to the private route, answered only for the current, focused workspace window', async () => {
  const entry = 'file:///app/dist/renderer/index.html', callEntry = 'file:///app/dist/renderer/call-window.html';
  const routes = new Map(), runs = [];
  const answer = { schemaVersion: 1, state: 'none', note: viewOnceNote('none'), width: 0, height: 0, rgba: '' };
  const fake = (url, focused) => { const frame = { url }, win = { focused, frame, isFocused: () => win.focused, isDestroyed: () => false, webContents: { mainFrame: frame } }; return win; };
  const main = fake(entry, false), callWin = fake(callEntry, true);
  bindWorkspaceCapabilities({ 'viewOnce.open': ({ messageRef }) => { runs.push(messageRef); return answer; } }, {
    entrypoint: entry, window: () => main, eligible: () => false, consent: createVoiceRecordConsent(), dialog: { showMessageBox: () => assert.fail('no dialog') },
    callWindow: { window: () => callWin, entrypoint: callEntry },
    ipc: { handle: (name, handle) => routes.set(name, handle), removeHandler: (name) => routes.delete(name) } });
  assert.ok(routes.has(route), 'the private route is bound');
  assert.equal(routes.has('viewOnce.open'), false, 'no generic route consumes an item');
  const send = (event) => routes.get(route)(event, { messageRef: ref1 });
  const event = { sender: main.webContents, senderFrame: main.frame };
  await refused(send(event), 'an unfocused window');
  main.focused = true;
  await refused(send({ sender: { mainFrame: main.frame }, senderFrame: main.frame }), 'a stale or other webContents');
  await refused(send({ sender: main.webContents, senderFrame: { url: entry } }), 'a frame that is not the main frame');
  await refused(send({ sender: main.webContents, senderFrame: { ...main.frame, url: 'file:///other.html' } }), 'a wrong-url frame');
  await refused(send({ sender: callWin.webContents, senderFrame: callWin.frame }), 'the call window');
  assert.deepEqual(runs, [], 'nothing was consumed by any refusal');
  assert.deepEqual(await send(event), answer);
  assert.deepEqual(runs, [ref1], 'the focused, current workspace main frame is answered once');
});

test('MSGR-11.287 N2f the route name is one exported constant, and the preload sends the same literal', async () => {
  const ns = await import('../dist/main/view-once-security.js');
  assert.equal(ns.viewOnceOpenRoute, route);
  assert.ok((await readFile(new URL('../src/preload/preload.cjs', import.meta.url), 'utf8')).includes(`'${route}'`));
});

// ---- N2: the production renderer through the shipped preload ---------------------------------------------------------------------------

const pngBytes = () => Buffer.from(Array.from({ length: pngSize.height }, (_, y) => Array.from({ length: pngSize.width }, (_, x) => pngPixel(x, y))).flat(2));

/** Alice's chat open with one view-once photo received; the production view-once.js over the real dispatcher. */
async function tiles(v) {
  const view = await loadSearchUi(v, { composer: true, viewOnce: true });
  v.view = view;
  assert.equal(view.viewOnceLoaded, true, 'the production script loaded');
  await view.rendered(1);
  const ref = await v.receiveViewOnce(pngFixture());
  const loads = view.signals.transcript.length;
  view.row(ALICE).click();
  await view.until(() => view.signals.transcript.length > loads, 'chat opened');
  const t = view.by('transcript'), dialog = view.by('view-once'), canvas = view.by('view-once-canvas');
  const box = (m) => (m.className === 'msg-own' ? m : m.children[0]).children.find((c) => c.className === 'msg-file');
  const tile = () => { const m = t.children.filter((c) => c.dataset.kind === 'viewOnce')[0], b = box(m); return { m, b, open: b.children.find((c) => c.dataset.action === 'open'), said: b.children[2] }; };
  const steps = () => view.signals.viewOnce.length;
  const stepAfter = async (k, name) => { await view.until(() => steps() > k, name); return view.signals.viewOnce[k]; };
  const asks = (channel) => view.calls.filter((c) => c.channel === channel).length;
  return { view, t, dialog, canvas, tile, steps, stepAfter, asks, ref, retry: view.by('view-once-retry') };
}
async function click(u, node) { const k = u.steps(); node.dispatch('click', { isTrusted: true }); return u.stepAfter(k, 'dialog step after the click'); }
async function teardown(v) { try { await v.view?.idle(); } finally { await v.cleanup(); } }

test('MSGR-11.287 N2e through the production renderer: Open reaches the dispatcher only after its trusted click was seen by the preload', async () => {
  const v = await viewOnceFixture();
  try {
    const u = await tiles(v);
    const real = v.call, ipc = [];
    // The renderer's viewOnce.open goes through the shipped preload; its private route is answered by the real dispatcher.
    const gate = await loadPreload({ byId: (id) => u.view.by(id),
      invoke: (channel, payload) => { ipc.push(channel); return channel === route ? real('viewOnce.open', payload) : Promise.reject(new Error('capability refused')); } });
    v.call = (channel, payload) => (channel === 'viewOnce.open' ? gate.bridge.invoke('viewOnce.open', payload) : real(channel, payload));
    // 1: the renderer asks, but the preload never saw a trusted click: refused, nothing consumed.
    const failed = await click(u, u.tile().open);
    assert.deepEqual([failed.state, failed.canvas], ['failed', null]);
    assert.equal(v.consumeRecord(u.ref), undefined, 'no consume record');
    assert.deepEqual(ipc, [], 'nothing reached the private route');
    const k = u.steps();
    u.dialog.dispatch('keydown', { key: 'Escape' });
    await u.stepAfter(k, 'closed by Escape');
    // 2: the same click, seen first by the preload's capture-phase listener: the exact pixels.
    gate.click(u.tile().open);
    const shown = await click(u, u.tile().open);
    assert.deepEqual([shown.state, shown.canvas], ['shown', [pngSize.width, pngSize.height]]);
    assert.ok(Buffer.from(u.canvas.bitmap).equals(pngBytes()), 'the fixture\'s own pixels, byte for byte');
    assert.deepEqual(ipc, [route]);
    assert.equal(u.asks('viewOnce.open'), 2);
  } finally { await teardown(v); }
});

// ---- N3 -------------------------------------------------------------------------------------------------------------------------------

/** An opened tile whose next viewOnce.status call fails (a controlled bridge failure); the dialog is closed again. */
async function openedThenBroken(v) {
  const u = await tiles(v);
  await click(u, u.tile().open);
  const k = u.steps();
  u.dialog.dispatch('keydown', { key: 'Escape' });
  await u.stepAfter(k, 'closed by Escape');
  const real = v.call;
  v.call = (channel, payload) => (channel === 'viewOnce.status' && payload.messageRef !== '' ? Promise.reject(new Error('capability refused')) : real(channel, payload));
  return u;
}

test('MSGR-11.287 N3a a failed viewOnce.status call on an opened tile says so: state failed, the existing sentence, no Try again, no new viewOnce.open', async () => {
  const v = await viewOnceFixture();
  try {
    const u = await openedThenBroken(v);
    const step = await click(u, u.tile().b);
    assert.deepEqual([step.state, step.open, step.note, step.canvas, step.retry], ['failed', true, failedNote, null, false]);
    assert.equal(u.asks('viewOnce.open'), 1, 'only the original ask: the spent item is never asked again');
  } finally { await teardown(v); }
});

test('MSGR-11.287 N3c Close after that failure hides the dialog, drops the canvas, returns focus to the tile, and the tile still reads Opened (regression)', async () => {
  const v = await viewOnceFixture();
  try {
    const u = await openedThenBroken(v);
    await click(u, u.tile().b);
    const k = u.steps();
    u.dialog.dispatch('keydown', { key: 'Escape' });
    const closed = await u.stepAfter(k, 'closed after the failure');
    assert.deepEqual([closed.state, closed.open, u.canvas.width, u.canvas.height, u.canvas.hidden], ['closed', false, 0, 0, true]);
    const after = u.tile();
    assert.equal(u.view.focused(), after.b, 'focus returns to the tile');
    assert.deepEqual([after.said.textContent, after.b.dataset.state], ['Opened', 'opened']);
  } finally { await teardown(v); }
});
