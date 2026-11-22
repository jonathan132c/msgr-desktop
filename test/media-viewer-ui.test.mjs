// MSGR-14.11-DESKTOP AC1 + AC2 through the production UI: the verbatim ui.js + chats.js + search.js + transcript.js +
// compose.js + viewer.js (fixtures/chats/chats-ui.mjs `viewer: true`, whose canvas models one bitmap per canvas that a width or
// height write resets), answered through the production dispatcher by the REAL attachment path, media worker code and media
// protection (fixtures/attachments/harness.mjs). Assertions are MEASURED: the painted bitmap byte for byte against the fixtures'
// own pixel functions (never the production decoder), the canvas size, the numeric zoom of its layout size, the focused node,
// and which attachments.image asks were made with which opaque ref. Every wait is on a named signal (#viewer data-state per
// step, the thumbnails' paints, the poll timer); time only moves on tick().
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { alice } from './fixtures/messages/harness.mjs';
import { attachmentsFixture } from './fixtures/attachments/harness.mjs';
import { jpegFixture, jpegLevels, jpegRgb, pngFixture, pngPixel, pngSize } from './fixtures/attachments/exif-fixtures.mjs';
import { loadSearchUi } from './fixtures/search/search-ui.mjs';

const ALICE = 'Alice Liddell';
const painted = (c) => c !== null && c.parentNode !== null && c.bitmap !== null && c.bitmap.some((v) => v !== 0);
const pngBytes = () => Buffer.from(Array.from({ length: pngSize.height }, (_, y) => Array.from({ length: pngSize.width }, (_, x) => pngPixel(x, y))).flat(2));
/** The zoom as LAYOUT size (style width/height over the fitted size `base`), so a zoomed picture's every edge scrolls into view;
 * never a transform (a centre-origin scale spills past the top/left edges, which no scrolling reaches). */
const zoomOf = (c, base = { width: c.width, height: c.height }) => {
  assert.equal(c.style.transform ?? '', '', 'zoom is never a CSS transform');
  if (!c.style.width && !c.style.height) return 1;
  const zw = parseFloat(c.style.width) / base.width, zh = parseFloat(c.style.height) / base.height;
  assert.ok(Math.abs(zw - zh) < 1e-9, `the aspect ratio holds: ${c.style.width} x ${c.style.height}`);
  return zw;
};

/** Teardown waits on the renderer's own signal first: every bridge call it made has been answered (view.idle(), bounded and
 * named), so no dispatcher write is still landing in the store directory while cleanup closes and removes it (the ENOTEMPTY
 * the verification lane saw on rmdir of device-store under load). */
async function teardown(a) { try { await a.view?.idle(); } finally { await a.cleanup(); } }

/** Alice's chat open with `files` received (PNG, then a PDF, then a JPEG by default) and every image's thumbnail painted. */
async function viewer(a, files = [[pngFixture(), 'one.png', 'image/png'], [Buffer.from('%PDF-1.7 text'), 'doc.pdf', 'application/pdf'], [jpegFixture(), 'two.jpg', 'image/jpeg']]) {
  const view = await loadSearchUi(a, { composer: true, viewer: true });
  a.view = view;
  await view.rendered(1);
  const t = view.by('transcript'), a1 = a.f.device(alice, 1);
  await a.f.pairWith(a1);
  for (const [i, [bytes, fileName, contentType]] of files.entries()) {
    await a.f.deliver([await a.f.frame(a1, a.peerUpload(bytes, { fileName, contentType, timestamp: a.h.clock.now - 100 + i }))]);
  }
  await a.settled('downloaded');
  const loads = view.signals.transcript.length;
  view.row(ALICE).click();
  await view.until(() => view.signals.transcript.length > loads, 'chat opened');
  const thumbOf = (m) => { const box = (m.className === 'msg-own' ? m : m.children[0]).children[2]; return box ? box.children.find((c) => c.className === 'msg-thumb') ?? null : null; };
  const images = files.filter(([, , type]) => type.startsWith('image/')).length;
  const thumbs = () => t.children.map(thumbOf).filter((c) => c !== null);
  await view.until(() => thumbs().filter(painted).length === images, 'every thumbnail painted');
  const dialog = view.by('viewer'), canvas = view.by('viewer-canvas');
  const steps = () => view.signals.viewer.length;
  /** The viewer's next step after `n` steps (bounded, named). */
  const stepAfter = async (n, name) => { await view.until(() => steps() > n, name); return view.signals.viewer[n]; };
  const asks = () => view.calls.filter((c) => c.channel === 'attachments.image').map((c) => JSON.parse(c.payload).messageRef);
  /** Ticks the once-a-second timers until `ok` holds (bounded). */
  const tickUntil = async (ok, name) => {
    for (let i = 0; i < 5 && !ok(); i++) { await view.until(() => view.timers.length > 0, `${name}: tick armed`); view.tick(); await view.until(() => ok() || view.timers.length > 0, `${name}: tick ran`); }
    await view.until(ok, name);
  };
  return { view, t, thumbs, dialog, canvas, steps, stepAfter, asks, tickUntil, refOf: (thumb) => { let n = thumb; while (n.parentNode !== t) n = n.parentNode; return n.dataset.messageRef; } };
}
/** A trusted click on `thumb`, then the viewer's step. */
async function open(u, thumb) {
  const n = u.steps();
  thumb.dispatch('click', { isTrusted: true });
  return u.stepAfter(n, 'viewer step after opening');
}

test('AC1: a trusted click on an inline thumbnail opens the viewer dialog and paints the picture from attachments.image: the exact pixels, its size, no URL', async () => {
  const a = await attachmentsFixture();
  try {
    const u = await viewer(a), [png] = u.thumbs();
    assert.deepEqual([u.dialog.hidden, u.dialog.getAttribute('role'), u.dialog.getAttribute('aria-modal')], [true, 'dialog', 'true']);
    const step = await open(u, png);
    assert.deepEqual([step.state, step.open, step.count, step.prev, step.next], ['shown', true, '1 of 2', false, true]);
    assert.deepEqual([u.canvas.width, u.canvas.height, u.canvas.hidden, u.canvas.paints], [pngSize.width, pngSize.height, false, 1]);
    assert.ok(Buffer.from(u.canvas.bitmap).equals(pngBytes()), 'the measured bitmap is the fixture\'s own pixels, byte for byte');
    assert.deepEqual(u.asks(), [u.refOf(png)], 'one ask, by the message\'s opaque ref');
    assert.equal(u.view.focused(), u.view.by('viewer-close'), 'focus moves into the dialog');
    const source = await readFile(new URL('../src/renderer/viewer.js', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /createObjectURL|data:image|\.src\s*=|innerHTML|fetch\(|localStorage/, 'no image URL, network or storage in the viewer');
    assert.deepEqual([...new Set([...source.matchAll(/invoke\('([^']+)'/g)].map((m) => m[1]))], ['attachments.image'], 'its one channel');
  } finally { await teardown(a); }
});

test('AC1: only a user\'s own activation opens it: untrusted clicks/keys, a held-key repeat and clicks beside the thumbnail ask nothing; Enter and Space do', async () => {
  const a = await attachmentsFixture();
  try {
    const u = await viewer(a), [png] = u.thumbs();
    png.dispatch('click'); png.click(); png.dispatch('keydown', { key: 'Enter' }); png.dispatch('keydown', { key: 'Enter', isTrusted: true, repeat: true });
    png.parentNode.dispatch('click', { isTrusted: true }); u.t.dispatch('click', { isTrusted: true });
    assert.deepEqual([u.asks(), u.dialog.hidden, u.steps()], [[], true, 0], 'nothing asked, nothing shown');
    png.focus();
    assert.equal(u.view.focused(), png, 'the thumbnail takes keyboard focus');
    let n = u.steps();
    assert.equal(png.dispatch('keydown', { key: 'Enter', isTrusted: true }).defaultPrevented, true);
    assert.equal((await u.stepAfter(n, 'opened by Enter')).state, 'shown');
    u.dialog.dispatch('keydown', { key: 'Escape' });
    n = u.steps();
    png.dispatch('keydown', { key: ' ', isTrusted: true });
    assert.equal((await u.stepAfter(n, 'opened by Space')).state, 'shown');
    assert.equal(u.asks().length, 2);
  } finally { await teardown(a); }
});

test('AC1: scroll and pinch zoom MEASURABLY scale the picture (the canvas layout size), within the 1x..8x bounds; 0 resets', async () => {
  const a = await attachmentsFixture();
  try {
    const u = await viewer(a), [png] = u.thumbs();
    await open(u, png);
    const stage = u.view.by('viewer-stage');
    assert.equal(zoomOf(u.canvas), 1);
    assert.equal(u.canvas.dispatch('wheel', { deltaY: -100 }).defaultPrevented, true, 'the wheel zooms instead of scrolling the page');
    assert.equal(zoomOf(u.canvas), 1.25, 'one wheel notch in: x1.25');
    u.canvas.dispatch('wheel', { deltaY: -50, ctrlKey: true });
    assert.ok(Math.abs(zoomOf(u.canvas) - 1.25 * Math.exp(0.5)) < 1e-9, `a pinch out (ctrl+wheel) scales by its size: ${zoomOf(u.canvas)}`);
    u.canvas.dispatch('wheel', { deltaY: 30, ctrlKey: true });
    assert.ok(Math.abs(zoomOf(u.canvas) - 1.25 * Math.exp(0.2)) < 1e-9, 'a pinch in scales back down');
    for (let i = 0; i < 30; i++) stage.dispatch('wheel', { deltaY: -100 });
    assert.deepEqual([zoomOf(u.canvas), u.canvas.dataset.zoom], [8, '8'], 'clamped at 8x');
    for (let i = 0; i < 30; i++) stage.dispatch('wheel', { deltaY: 100 });
    assert.deepEqual([zoomOf(u.canvas), u.canvas.style.width, u.canvas.style.height], [1, '', ''], 'clamped at 1x (fit: the stylesheet sizes it)');
    u.dialog.dispatch('keydown', { key: '+' }); u.dialog.dispatch('keydown', { key: '+' });
    assert.equal(zoomOf(u.canvas), 1.5625);
    u.dialog.dispatch('keydown', { key: '0' });
    assert.equal(zoomOf(u.canvas), 1);
    assert.deepEqual([u.canvas.width, u.canvas.height], [pngSize.width, pngSize.height], 'zoom never re-asks or repaints: the bitmap stays');
    assert.equal(u.asks().length, 1);
  } finally { await teardown(a); }
});

test('MSGR-11.84 N2a: a horizontal-only wheel scroll keeps its default (the page may scroll) and zooms nothing', async () => {
  const a = await attachmentsFixture();
  try {
    const u = await viewer(a), [png] = u.thumbs();
    await open(u, png);
    const stage = u.view.by('viewer-stage');
    stage.dispatch('wheel', { deltaY: -100 });
    assert.equal(zoomOf(u.canvas), 1.25);
    const width = u.canvas.style.width;
    assert.equal(u.canvas.dispatch('wheel', { deltaX: 120, deltaY: 0 }).defaultPrevented, false, 'deltaX only: not swallowed');
    assert.equal(stage.dispatch('wheel', { deltaX: -40, deltaY: 0, ctrlKey: true }).defaultPrevented, false);
    assert.deepEqual([zoomOf(u.canvas), u.canvas.style.width], [1.25, width], 'the measured layout size is unchanged');
    assert.equal(stage.dispatch('wheel', { deltaX: 30, deltaY: -100 }).defaultPrevented, true, 'a vertical component still zooms');
    assert.ok(Math.abs(zoomOf(u.canvas) - 1.5625) < 1e-9);
  } finally { await teardown(a); }
});

test('MSGR-11.84 N2b: a plain wheel zooms in proportion to deltaY: ten trackpad events of 10 px scale like one 100 px notch (x1.25), not x1.25 each', async () => {
  const a = await attachmentsFixture();
  try {
    const u = await viewer(a), [png] = u.thumbs();
    await open(u, png);
    const stage = u.view.by('viewer-stage');
    for (let i = 0; i < 10; i++) assert.equal(stage.dispatch('wheel', { deltaY: -10 }).defaultPrevented, true);
    assert.ok(Math.abs(zoomOf(u.canvas) - 1.25) < 1e-9, `ten 10 px events: ${zoomOf(u.canvas)}`);
    for (let i = 0; i < 4; i++) stage.dispatch('wheel', { deltaY: 25 });
    assert.ok(Math.abs(zoomOf(u.canvas) - 1) < 1e-9, 'and back out by the same total distance');
    assert.equal(u.asks().length, 1, 'zoom never re-asks');
  } finally { await teardown(a); }
});

test('AC1: a zoomed picture is reachable to every edge: zoom grows the fitted LAYOUT size (no transform) and the stage centres by auto margins, not flex alignment', async () => {
  const a = await attachmentsFixture();
  try {
    const u = await viewer(a), [png] = u.thumbs();
    await open(u, png);
    const stage = u.view.by('viewer-stage');
    // A stage half the picture's width: the fitted (1x) size is 4 x 2, so 2x lays the canvas out at 8 x 4 px.
    stage.clientWidth = pngSize.width / 2; stage.clientHeight = 100;
    u.dialog.dispatch('keydown', { key: '+' });
    const fit = { width: pngSize.width / 2, height: pngSize.height / 2 };
    assert.ok(Math.abs(zoomOf(u.canvas, fit) - 1.25) < 1e-9, `${u.canvas.style.width} x ${u.canvas.style.height}`);
    for (let i = 0; i < 3; i++) u.dialog.dispatch('keydown', { key: '-' });
    for (let i = 0; i < 30; i++) stage.dispatch('wheel', { deltaY: -100 });
    assert.deepEqual([u.canvas.style.width, u.canvas.style.height, u.canvas.style.maxWidth, u.canvas.style.maxHeight], ['32px', '16px', 'none', 'none'], '8x of the fitted 4 x 2');
    // A resized stage re-fits the zoomed size (the platform's resize step).
    stage.clientWidth = pngSize.width; u.view.relayout();
    assert.deepEqual([u.canvas.style.width, u.canvas.style.height], ['64px', '32px']);
    u.dialog.dispatch('keydown', { key: '0' });
    assert.deepEqual([u.canvas.style.width, u.canvas.style.maxWidth, u.canvas.dataset.zoom], ['', '', '1']);
    const css = await readFile(new URL('../src/renderer/workspace.css', import.meta.url), 'utf8');
    const rule = (sel) => new RegExp(`^\\${sel} \\{([^}]*)\\}`, 'm').exec(css)?.[1] ?? '';
    assert.doesNotMatch(rule('.viewer-stage'), /align-items:\s*center|justify-content:\s*center/, 'flex centring would clip the overflow past the top/left edges');
    assert.match(rule('.viewer-stage'), /overflow: auto/);
    assert.match(rule('.viewer-canvas'), /margin: auto/, 'auto margins centre a small picture and fall to 0 for an overflowing one');
    assert.doesNotMatch(rule('.viewer-canvas'), /transform/);
  } finally { await teardown(a); }
});

test('AC1: a held arrow key (repeat) steps nothing, and arrows pressed while an ask is in flight coalesce: ONE further ask, for the newest image', async () => {
  const a = await attachmentsFixture();
  try {
    const four = [[pngFixture(), '1.png', 'image/png'], [jpegFixture(), '2.jpg', 'image/jpeg'], [pngFixture(), '3.png', 'image/png'], [jpegFixture(), '4.jpg', 'image/jpeg']];
    const u = await viewer(a, four), thumbs = u.thumbs();
    await open(u, thumbs[0]);
    u.dialog.dispatch('keydown', { key: 'ArrowRight', repeat: true }); u.dialog.dispatch('keydown', { key: 'ArrowLeft', repeat: true });
    assert.deepEqual([u.asks().length, u.view.showViewer().count], [1, '1 of 4'], 'a held-key repeat asks nothing and moves nothing');
    const n = u.steps();
    // Three presses in one turn: the first asks image 2; 3 and 4 arrive while it is in flight, so only image 4 is asked next.
    for (let i = 0; i < 3; i++) u.dialog.dispatch('keydown', { key: 'ArrowRight' });
    assert.equal(u.view.showViewer().count, '4 of 4', 'the position follows every press at once');
    await u.view.until(() => u.view.signals.viewer.slice(n).some((s) => s.state === 'shown'), 'the newest image shown');
    assert.deepEqual(u.asks(), [thumbs[0], thumbs[1], thumbs[3]].map(u.refOf), 'image 3 (superseded while queued) was never asked');
    assert.deepEqual([u.view.signals.viewer.slice(n).map((s) => s.state), u.canvas.width], [['shown'], 16], 'one step, the last JPEG');
  } finally { await teardown(a); }
});

test('AC1: the keyboard still drives the viewer after a click on the picture moved focus out of the buttons (focus on body): Escape, arrows, Tab', async () => {
  const a = await attachmentsFixture();
  try {
    const u = await viewer(a), [png, jpg] = u.thumbs(), body = u.view.body;
    await open(u, png);
    // A click on the picture blurs the focused header button; in the platform focus then lands on body (or the tabindex=-1 dialog).
    u.canvas.dispatch('click', { isTrusted: true }); body.focus();
    let n = u.steps();
    body.dispatch('keydown', { key: 'ArrowRight' });
    assert.equal((await u.stepAfter(n, 'next image from body')).count, '2 of 2');
    body.focus();
    assert.equal(body.dispatch('keydown', { key: 'Tab' }).defaultPrevented, true);
    assert.equal(u.view.focused(), u.view.by('viewer-prev'), 'Tab from outside comes back into the dialog');
    body.focus();
    n = u.steps();
    assert.equal(body.dispatch('keydown', { key: 'Escape' }).defaultPrevented, true);
    assert.deepEqual([u.view.signals.viewer[n]?.state, u.dialog.hidden, u.view.focused()], ['closed', true, jpg], 'Escape closes and returns focus');
    // Closed, the same keys on body do nothing to it.
    body.dispatch('keydown', { key: 'ArrowLeft' }); body.dispatch('keydown', { key: 'Escape' });
    assert.equal(u.steps(), n + 1);
  } finally { await teardown(a); }
});

test('AC1: ArrowRight / ArrowLeft step through the chat\'s images by opaque ref (a non-image message is skipped), each a FRESH ask; the ends stay', async () => {
  const a = await attachmentsFixture();
  try {
    const u = await viewer(a), [png, jpg] = u.thumbs();
    await open(u, png);
    let n = u.steps();
    u.dialog.dispatch('keydown', { key: 'ArrowRight' });
    const second = await u.stepAfter(n, 'next image');
    assert.deepEqual([second.state, second.count, second.prev, second.next], ['shown', '2 of 2', true, false]);
    assert.deepEqual([u.canvas.width, u.canvas.height], [16, 16], 'the JPEG');
    for (const [i, [x, y]] of [[0, 0], [15, 0], [0, 15], [15, 15]].entries()) {
      assert.deepEqual([...u.canvas.bitmap.subarray((y * 16 + x) * 4, (y * 16 + x) * 4 + 4)], [...jpegRgb(jpegLevels.y[i]), 255], `JPEG block ${i}`);
    }
    n = u.steps();
    u.dialog.dispatch('keydown', { key: 'ArrowRight' });
    assert.deepEqual([u.steps(), u.asks().length], [n, 2], 'the last image stays: nothing asked');
    u.dialog.dispatch('keydown', { key: 'ArrowLeft' });
    assert.equal((await u.stepAfter(n, 'previous image')).count, '1 of 2');
    assert.ok(Buffer.from(u.canvas.bitmap).equals(pngBytes()));
    assert.deepEqual(u.asks(), [u.refOf(png), u.refOf(jpg), u.refOf(png)], 'one fresh ask per step, by ref; the PDF was never asked');
    n = u.steps();
    u.dialog.dispatch('keydown', { key: 'ArrowLeft' });
    assert.deepEqual([u.steps(), u.asks().length], [n, 3], 'the first image stays');
    u.view.by('viewer-next').click();
    assert.equal((await u.stepAfter(n, 'Next button')).count, '2 of 2', 'the header buttons step the same way');
  } finally { await teardown(a); }
});

test('AC1: Escape closes the viewer, zeroes and drops its pixels, and returns focus to the thumbnail of the image it showed', async () => {
  const a = await attachmentsFixture();
  try {
    const u = await viewer(a), [png, jpg] = u.thumbs();
    await open(u, png);
    let n = u.steps();
    assert.equal(u.dialog.dispatch('keydown', { key: 'Escape' }).defaultPrevented, true);
    assert.deepEqual(u.view.signals.viewer[n], { state: 'closed', open: false, note: null, count: '1 of 2', prev: false, next: true });
    assert.deepEqual([u.canvas.width, u.canvas.height, u.canvas.bitmap.every((v) => v === 0), u.canvas.hidden], [0, 0, true, true], 'pixels gone at once');
    assert.equal(u.view.focused(), png, 'focus back on the opener');
    // After stepping on, focus returns to the image last shown; Close does the same as Escape.
    await open(u, png);
    n = u.steps();
    u.dialog.dispatch('keydown', { key: 'ArrowRight' });
    await u.stepAfter(n, 'next image');
    u.view.by('viewer-close').click();
    assert.deepEqual([u.dialog.hidden, u.view.focused(), u.canvas.width], [true, jpg, 0]);
  } finally { await teardown(a); }
});

test('AC1: the dialog keeps Tab inside it (aria-modal): focus cycles over its enabled controls', async () => {
  const a = await attachmentsFixture();
  try {
    const u = await viewer(a), [png] = u.thumbs(), next = u.view.by('viewer-next'), close = u.view.by('viewer-close');
    await open(u, png);
    close.dispatch('keydown', { key: 'Tab' });
    assert.equal(u.view.focused(), next, 'Previous is disabled on the first image, so Tab wraps to Next');
    next.dispatch('keydown', { key: 'Tab' });
    assert.equal(u.view.focused(), close);
    close.dispatch('keydown', { key: 'Tab', shiftKey: true });
    assert.equal(u.view.focused(), next);
  } finally { await teardown(a); }
});

test('AC2: a hidden page clears the viewer AT ONCE (bitmap zeroed, size 0, closed) and nothing is asked while hidden; showing it again re-opens nothing', async () => {
  const a = await attachmentsFixture();
  try {
    const u = await viewer(a), [png] = u.thumbs();
    await open(u, png);
    const n = u.steps(), asked = u.asks().length;
    u.view.setHidden(true);
    assert.deepEqual([u.dialog.hidden, u.canvas.width, u.canvas.bitmap.every((v) => v === 0), u.view.signals.viewer[n]?.state], [true, 0, true, 'protected'], 'synchronously');
    for (let i = 0; i < 2; i++) { await u.view.until(() => u.view.timers.length > 0, 'tick armed'); u.view.tick(); }
    u.view.setHidden(false);
    await u.view.until(() => u.thumbs().some(painted), 'thumbnails repainted once shown');
    assert.deepEqual([u.asks().length, u.dialog.hidden, u.canvas.paints], [asked, true, 1], 'no viewer ask or paint until the user opens it again');
    await open(u, u.thumbs()[0]);
    assert.deepEqual([u.asks().length, u.canvas.paints], [asked + 1, 2], 'a reveal is a fresh ask');
  } finally { await teardown(a); }
});

for (const [condition, apply, lift] of [
  ['the screen locks', (a) => a.protection.screenLocked(true), (a) => a.protection.screenLocked(false)],
  ['the window is minimized (main-process hide/minimize while the page still reports visible)', (a) => a.protection.windowHidden(true), (a) => a.protection.windowHidden(false)],
  ['the computer is unlinked (the linked port reads the store closed, as the one wipe closes it first)', (a) => { a.links.closed = true; }, (a) => { a.links.closed = false; }]]) {
  test(`AC2: when ${condition}, the viewer's protection tick (the protection-only form) clears and closes it; lifting it shows nothing until a new ask`, async () => {
    const a = await attachmentsFixture();
    try {
      const u = await viewer(a), [png] = u.thumbs();
      await open(u, png);
      const asked = u.asks().length, paints = u.canvas.paints;
      apply(a);
      await u.tickUntil(() => u.dialog.hidden, 'closed on the protected answer');
      assert.deepEqual([u.canvas.width, u.canvas.bitmap.every((v) => v === 0), u.view.signals.viewer.at(-1).state], [0, true, 'protected']);
      assert.ok(u.asks().slice(asked).length >= 1 && u.asks().slice(asked).every((ref) => ref === ''), 'only the protection-only form was asked');
      lift(a);
      await u.tickUntil(() => u.thumbs().some(painted), 'thumbnails back after protection lifted');
      assert.deepEqual([u.dialog.hidden, u.canvas.paints], [true, paints], 'the viewer stays closed, nothing repainted by itself');
    } finally { await teardown(a); }
  });
}

test('AC2: opened while protection already holds (locked before the click), the answer is protected: nothing is ever painted', async () => {
  const a = await attachmentsFixture();
  try {
    const u = await viewer(a), [png] = u.thumbs();
    a.protection.screenLocked(true);
    const step = await open(u, png);
    assert.deepEqual([step.state, step.open, u.canvas.paints, u.canvas.width], ['protected', false, 0, 0]);
  } finally { await teardown(a); }
});

test('AC3: a decoder failure shows no picture, says so, and never falls back to other bytes; opening again retries with a fresh worker', async () => {
  const a = await attachmentsFixture();
  try {
    const u = await viewer(a), [png] = u.thumbs();
    a.mediaWorker.state.fault = 'exit';
    const step = await open(u, png);
    assert.deepEqual([step.state, step.open, step.note, u.canvas.paints, u.canvas.hidden], ['failed', true, "Couldn't show the image. Open it again to retry.", 0, true]);
    u.dialog.dispatch('keydown', { key: 'Escape' });
    assert.equal((await open(u, png)).state, 'shown');
  } finally { await teardown(a); }
});

test('AC1: a thumbnail outside the ACTIVE transcript (moved into a multi-chat preview log) opens nothing; multichat.js makes it inert there', async () => {
  const a = await attachmentsFixture();
  try {
    const u = await viewer(a), [png] = u.thumbs();
    let message = png; while (message.parentNode !== u.t) message = message.parentNode;
    // The message node now lives outside #transcript, as multichat.js keep() moves it into a preview column's log.
    const previewLog = u.view.by('typing-live') ?? u.view.by('composer-note');
    previewLog.appendChild(message);
    png.dispatch('click', { isTrusted: true }); png.dispatch('keydown', { key: 'Enter', isTrusted: true });
    assert.deepEqual([u.asks(), u.dialog.hidden], [[], true]);
    // Canary: the other thumbnail, still in #transcript, does open (so the refusal above was not a dead path).
    assert.equal((await open(u, u.thumbs()[0])).state, 'shown');
    const multichat = await readFile(new URL('../src/renderer/multichat.js', import.meta.url), 'utf8');
    assert.match(multichat, /n\.className === 'msg-link' \|\| n\.className === 'msg-thumb'/, 'inert(): the thumbnail joins the links (tabIndex -1, aria-disabled) in a preview');
  } finally { await teardown(a); }
});

test('AC1/AC4: the markup and theme: a labelled modal dialog after the columns, viewer.js loaded after quote.js, every visual value a token or --ws- name', async () => {
  const html = await readFile(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  const css = await readFile(new URL('../src/renderer/workspace.css', import.meta.url), 'utf8');
  // tabindex=-1: a click on the picture, stage or note focuses the dialog itself, so focus never falls to body behind it.
  assert.match(html, /<div id="viewer" class="viewer" role="dialog" aria-modal="true" aria-labelledby="viewer-title" tabindex="-1" hidden>/);
  for (const [id, label] of [['viewer-prev', 'Previous image'], ['viewer-next', 'Next image'], ['viewer-close', 'Close viewer']]) assert.match(html, new RegExp(`id="${id}" class="button-icon" type="button" aria-label="${label}"`));
  assert.match(html, /<canvas id="viewer-canvas" class="viewer-canvas" role="img" aria-label="Image" hidden><\/canvas>/);
  // The transcript helpers retain their order; MSGR-19.3-DESKTOP's toasts.js follows delete.js.
  assert.match(html, /<script src="\.\/typing\.js" defer><\/script><script src="\.\/quote\.js" defer><\/script><script src="\.\/viewer\.js" defer><\/script><script src="\.\/gif\.js" defer><\/script><script src="\.\/preview\.js" defer><\/script><script src="\.\/reactions\.js" defer><\/script><script src="\.\/pins\.js" defer><\/script><script src="\.\/delete\.js" defer><\/script><script src="\.\/toasts\.js" defer><\/script><\/head>/);
  assert.match(html, /<!-- MSGR-14\.11-DESKTOP: the image viewer[^>]*Named gap: the design of record has no viewer artboard/);
  const rules = css.match(/^\.(?:viewer|msg-thumb|msg-own \.msg-thumb|column-preview \.msg-thumb)[^\n]*$/gm) ?? [];
  assert.ok(rules.length >= 9, String(rules.length));
  for (const rule of rules) assert.doesNotMatch(rule, /#[0-9a-f]{3,8}\b|rgba?\(|\d+px/i, `no literal color or size: ${rule}`);
  assert.match(css, /^\.viewer \{ position: fixed; inset: 0;[^}]*background: var\(--color-bg\);/m, 'opaque: nothing behind it shows through');
});
