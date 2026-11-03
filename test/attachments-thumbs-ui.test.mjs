// MSGR-14.20-DESKTOP AC2 through the production UI: the verbatim ui.js + chats.js + search.js + transcript.js + compose.js
// (fixtures/chats/chats-ui.mjs, whose canvas models one bitmap per canvas that a width/height write resets), answered
// through the production dispatcher by the REAL attachment path and media protection (fixtures/attachments/harness.mjs).
// Assertions are on MEASURED canvas state (the painted bitmap, its size, whether it is still attached), never on mere element
// presence; each wait is on #transcript data-thumbs (one per paint/clear pass that changed what shows) or the poll timer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { prepareMedia } from '../dist/main/media-worker.js';
import { alice } from './fixtures/messages/harness.mjs';
import { attachmentsFixture } from './fixtures/attachments/harness.mjs';
import { pngFixture, pngSize } from './fixtures/attachments/exif-fixtures.mjs';
import { loadSearchUi } from './fixtures/search/search-ui.mjs';

const ALICE = 'Alice Liddell';
const expected = () => Buffer.from(prepareMedia({ v: 'msgr-media-decode/1', id: 1, bytes: pngFixture() }).thumb.rgba);

async function received(a) {
  const view = await loadSearchUi(a, { composer: true });
  await view.rendered(1);
  const t = view.by('transcript'), a1 = a.f.device(alice, 1);
  await a.f.pairWith(a1);
  await a.f.deliver([await a.f.frame(a1, a.peerUpload(pngFixture(), { fileName: 'photo.png', contentType: 'image/png', timestamp: a.h.clock.now - 100 }))]);
  await a.settled('downloaded');
  const loads = view.signals.transcript.length;
  view.row(ALICE).click();
  await view.until(() => view.signals.transcript.length > loads, 'chat opened');
  const box = () => { const n = t.children.at(-1); return (n.className === 'msg-own' ? n : n.children[0]).children[2]; };
  const canvas = () => box().children.find((c) => c.className === 'msg-thumb') ?? null;
  const passes = () => Number(t.dataset.thumbs ?? 0);
  /** Runs the once-a-second tick until `ok` holds (bounded). */
  const tickUntil = async (ok, name) => {
    for (let i = 0; i < 5 && !ok(); i++) { await view.until(() => view.timers.length > 0, `${name}: tick armed`); view.tick(); await view.until(() => ok() || view.timers.length > 0, `${name}: tick ran`); }
    await view.until(ok, name);
  };
  return { view, t, box, canvas, passes, tickUntil, thumbCalls: () => view.calls.filter((c) => c.channel === 'attachments.thumbnail') };
}
const painted = (c) => c !== null && c.parentNode !== null && c.bitmap !== null && c.bitmap.some((v) => v !== 0);

test('a received image paints its thumbnail into a canvas from the main process\'s RGBA: exactly the worker\'s pixels, at the thumbnail size, no URL', async () => {
  const a = await attachmentsFixture();
  try {
    const u = await received(a);
    await u.view.until(() => painted(u.canvas()), 'thumbnail painted');
    const c = u.canvas();
    // MSGR-14.11-DESKTOP: the thumbnail is the image viewer's opener, a focusable, labelled button (media-viewer-ui.test.mjs).
    assert.deepEqual([c.width, c.height, c.paints, c.getAttribute('role'), c.getAttribute('aria-label'), c.tabIndex], [pngSize.width, pngSize.height, 1, 'button', 'Open image', 0]);
    assert.ok(Buffer.from(c.bitmap).equals(expected()), 'the measured bitmap is the worker\'s thumbnail, byte for byte');
    assert.equal(u.box().dataset.thumb, 'shown');
    assert.deepEqual(u.thumbCalls().map((x) => JSON.parse(x.payload).messageRef === u.t.children.at(-1).dataset.messageRef), [true], 'asked once, by its opaque ref');
    const search = await readFile(new URL('../src/renderer/search.js', import.meta.url), 'utf8');
    assert.doesNotMatch(search, /createObjectURL|data:image|\.src\s*=|innerHTML/, 'no image URL is ever made in the renderer');
  } finally { await a.cleanup(); }
});

test('hidden page: every painted thumbnail is cleared AT ONCE (bitmap zeroed, size 0, detached) before anything else runs; shown again it is repainted', async () => {
  const a = await attachmentsFixture();
  try {
    const u = await received(a);
    await u.view.until(() => painted(u.canvas()), 'thumbnail painted');
    const c = u.canvas(), calls = u.thumbCalls().length;
    u.view.setHidden(true);
    assert.deepEqual([c.parentNode, c.width, c.height, c.bitmap.every((v) => v === 0), u.canvas()], [null, 0, 0, true, null], 'cleared synchronously');
    // Nothing is asked or painted while hidden, however many ticks pass.
    for (let i = 0; i < 2; i++) { await u.view.until(() => u.view.timers.length > 0, 'tick armed'); u.view.tick(); }
    assert.deepEqual([u.thumbCalls().length, u.canvas()], [calls, null]);
    u.view.setHidden(false);
    await u.view.until(() => painted(u.canvas()), 'repainted once shown');
    assert.notEqual(u.canvas(), c, 'a fresh canvas');
  } finally { await a.cleanup(); }
});

for (const [condition, apply, lift] of [
  ['the screen locks', (a) => a.protection.screenLocked(true), (a) => a.protection.screenLocked(false)],
  ['the window is minimized (main-process hide/minimize while the page still reports visible)', (a) => a.protection.windowHidden(true), (a) => a.protection.windowHidden(false)],
  ['the computer is unlinked (the linked port reads the store closed, as the one wipe closes it first)', (a) => { a.links.closed = true; }, (a) => { a.links.closed = false; }]]) {
  test(`when ${condition}, the next tick's protected answer clears every painted thumbnail; once lifted it is repainted`, async () => {
    const a = await attachmentsFixture();
    try {
      const u = await received(a);
      await u.view.until(() => painted(u.canvas()), 'thumbnail painted');
      const c = u.canvas();
      apply(a);
      await u.tickUntil(() => c.parentNode === null, 'cleared on the protected answer');
      assert.deepEqual([c.width, c.bitmap.every((v) => v === 0), u.canvas(), u.box().dataset.thumb], [0, true, null, '']);
      const probes = u.thumbCalls().filter((x) => JSON.parse(x.payload).messageRef === '').length;
      assert.ok(probes >= 1, 'the tick asked the protection-only form');
      lift(a);
      await u.tickUntil(() => painted(u.canvas()), 'repainted after protection lifted');
    } finally { await a.cleanup(); }
  });
}
