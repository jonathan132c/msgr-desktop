// MSGR-14.12-DESKTOP AC1 + AC2 through the production UI: the verbatim ui.js + chats.js + search.js + transcript.js + compose.js +
// gif.js in one vm context (fixtures/chats/chats-ui.mjs `gif: true`: one bitmap per canvas that a width/height write resets,
// controlled timers, document.hidden, matchMedia for the OS reduced-motion switch), answered through the production dispatcher
// by the REAL attachment path, media worker code and media protection (fixtures/attachments/harness.mjs). Assertions are on
// MEASURED canvas state (the painted bitmap against the fixture's own frame pixels, whether it is still attached) and on the
// frame timers' own delays, never on element presence. Each wait is on a named signal: the file block's data-gif, the canvas's
// data-frame / paints, #transcript data-thumbs, a frame timer being armed with the GIF's delay.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { alice } from './fixtures/messages/harness.mjs';
import { attachmentsFixture, heldBoundary } from './fixtures/attachments/harness.mjs';
import { animatedGif, frameColors, framePixels, gifDelays, gifMetadataIn, nearBudgetGif, stillGif } from './fixtures/attachments/gif-fixtures.mjs';
import { loadSearchUi } from './fixtures/search/search-ui.mjs';

const ALICE = 'Alice Liddell';
const painted = (c) => c !== null && c !== undefined && c.parentNode !== null && c.bitmap !== null && c.bitmap.some((v) => v !== 0);
const shows = (c, k) => painted(c) && Buffer.from(c.bitmap).equals(framePixels(k));

async function teardown(a) { try { await a.view?.idle(); } finally { await a.cleanup(); } }

/** Alice's chat open with a GIF she sent (unsanitized by her client) received, its thumbnail painted and its player answered. */
async function received(a, { bytes = animatedGif(), reducedMotion = false } = {}) {
  const view = await loadSearchUi(a, { composer: true, gif: true, reducedMotion });
  a.view = view;
  assert.ok(view.gifLoaded, 'gif.js ran');
  await view.rendered(1);
  const t = view.by('transcript'), a1 = a.f.device(alice, 1);
  await a.f.pairWith(a1);
  await a.f.deliver([await a.f.frame(a1, a.peerUpload(bytes, { fileName: 'party.gif', contentType: 'image/gif', timestamp: a.h.clock.now - 100 }))]);
  await a.settled('downloaded');
  const loads = view.signals.transcript.length;
  view.row(ALICE).click();
  await view.until(() => view.signals.transcript.length > loads, 'chat opened');
  const message = () => t.children.at(-1) ?? null;
  const box = () => { const n = message(); return n ? (n.className === 'msg-own' ? n : n.children[0]).children[2] : null; };
  const canvas = () => box()?.children.find((c) => c.className === 'msg-thumb') ?? null;
  const button = () => box()?.children.find((c) => c.className === 'msg-gif-play') ?? null;
  const asks = () => view.calls.filter((c) => c.channel === 'attachments.animation' && JSON.parse(c.payload).cancel !== true).map((c) => JSON.parse(c.payload).messageRef);
  const frameTimers = () => view.timers.filter((x) => gifDelays.includes(x.ms));
  /** The frame timer armed with `ms` (the GIF's own delay) runs, alone. */
  const fire = async (ms, name) => {
    await view.until(() => view.timers.some((x) => x.ms === ms), `${name}: the ${ms} ms frame timer armed`);
    assert.equal(frameTimers().length, 1, `${name}: exactly one frame timer`);
    const [due] = view.timers.splice(view.timers.findIndex((x) => x.ms === ms), 1);
    due.fn();
  };
  const ready = () => view.until(() => box()?.dataset.gif !== undefined && canvas()?.dataset.frame !== undefined, 'the player answered and painted');
  /** Runs the once-a-second timers (search.js's poll / protection tick) until `ok` holds (bounded). */
  const tickUntil = async (ok, name) => {
    for (let i = 0; i < 6 && !ok(); i++) { await view.until(() => view.timers.length > 0, `${name}: tick armed`); view.tick(); await view.until(() => ok() || view.timers.length > 0, `${name}: tick ran`); }
    await view.until(ok, name);
  };
  await view.until(() => painted(canvas()), 'thumbnail painted');
  await ready();
  return { view, t, message, box, canvas, button, asks, frameTimers, fire, ready, tickUntil };
}

test('AC1 plays inline and loops: one attachments.animation ask by the opaque ref; each frame painted after ITS OWN delay (measured pixels); the last frame wraps to the first', async () => {
  const a = await attachmentsFixture();
  try {
    const u = await received(a), c = u.canvas();
    assert.deepEqual(u.asks(), [u.message().dataset.messageRef], 'asked once, by its opaque ref');
    assert.deepEqual([u.box().dataset.gif, c.dataset.frame, c.width, c.height], ['playing', '0', 4, 4]);
    assert.ok(shows(c, 0), 'frame 0 (red)');
    await u.fire(gifDelays[0], 'frame 0 -> 1');
    assert.deepEqual([c.dataset.frame, shows(c, 1)], ['1', true], 'frame 1 (green) after 100 ms');
    await u.fire(gifDelays[1], 'frame 1 -> 2');
    assert.deepEqual([c.dataset.frame, shows(c, 2)], ['2', true], 'frame 2 (blue) after 200 ms');
    await u.fire(gifDelays[2], 'frame 2 -> 0');
    assert.deepEqual([c.dataset.frame, shows(c, 0)], ['0', true], 'NETSCAPE loop forever: back to frame 0 after 300 ms');
    await u.fire(gifDelays[0], 'second loop');
    assert.ok(shows(c, 1));
    assert.equal(u.asks().length, 1, 'playing asks nothing more: the frames came in one answer');
    assert.deepEqual([u.button().textContent, u.button().getAttribute('aria-label'), u.button().type], ['Pause', 'Pause GIF', 'button']);
    const source = await readFile(new URL('../src/renderer/gif.js', import.meta.url), 'utf8');
    assert.deepEqual([...new Set([...source.matchAll(/invoke\('([^']+)'/g)].map((m) => m[1]))], ['attachments.animation'], 'its one channel');
    assert.doesNotMatch(source, /createObjectURL|data:image|\.src\s*=|innerHTML|console\.|localStorage|fetch\(/);
  } finally { await teardown(a); }
});

test('AC1 a finite NETSCAPE count plays that many times and stops on the last frame; Play replays from the first', async () => {
  const a = await attachmentsFixture();
  try {
    const u = await received(a, { bytes: animatedGif({ loop: 1 }) }), c = u.canvas();
    for (let round = 0; round < 2; round++) for (const [k, ms] of gifDelays.entries()) if (!(round === 1 && k === 2)) await u.fire(ms, `round ${round} frame ${k}`);
    assert.deepEqual([c.dataset.frame, shows(c, 2), u.frameTimers().length === 1], ['2', true, true], 'second play on its last frame');
    await u.fire(gifDelays[2], 'end of the second play');
    assert.deepEqual([u.frameTimers().length, c.dataset.frame, shows(c, 2), u.box().dataset.gif, u.button().textContent], [0, '2', true, 'paused', 'Play'], 'loop 1 = two plays, then still');
    u.button().dispatch('click', { isTrusted: true });
    assert.deepEqual([c.dataset.frame, shows(c, 0), u.box().dataset.gif], ['0', true, 'playing']);
    await u.fire(gifDelays[0], 'replaying');
    assert.ok(shows(c, 1));
  } finally { await teardown(a); }
});

test('AC1/AC2 Pause / Play act only on a trusted activation: a script-made click changes nothing; the user\'s click freezes the frame', async () => {
  const a = await attachmentsFixture();
  try {
    const u = await received(a), c = u.canvas();
    u.button().click();
    assert.deepEqual([u.box().dataset.gif, u.frameTimers().length], ['playing', 1], 'untrusted: still playing');
    await u.fire(gifDelays[0], 'frame 1');
    u.button().dispatch('click', { isTrusted: true });
    assert.deepEqual([u.box().dataset.gif, u.frameTimers().length, u.button().getAttribute('aria-label')], ['paused', 0, 'Play GIF']);
    await u.tickUntil(() => u.view.calls.filter((x) => x.channel === 'messages.open').length >= 2, 'a poll passed');
    assert.deepEqual([c.dataset.frame, shows(c, 1), u.frameTimers().length], ['1', true, 0], 'frozen across the poll');
    u.button().dispatch('click', { isTrusted: true });
    await u.fire(gifDelays[1], 'resumed');
    assert.ok(shows(c, 2));
  } finally { await teardown(a); }
});

test('AC2 hidden page: the frame timer stops and the canvas is cleared AT ONCE (bitmap zeroed, detached); nothing is asked while hidden; shown again it is asked AFRESH and plays from frame 0', async () => {
  const a = await attachmentsFixture();
  try {
    const u = await received(a), c = u.canvas();
    await u.fire(gifDelays[0], 'frame 1');
    u.view.setHidden(true);
    assert.deepEqual([u.frameTimers().length, c.parentNode, c.bitmap.every((v) => v === 0), u.box().dataset.gif, u.button()], [0, null, true, undefined, null], 'stopped and cleared synchronously');
    const asked = u.asks().length;
    for (let i = 0; i < 2; i++) { await u.view.until(() => u.view.timers.length > 0, 'tick armed'); u.view.tick(); }
    assert.deepEqual([u.asks().length, u.frameTimers().length], [asked, 0], 'nothing asked or advanced while hidden');
    u.view.setHidden(false);
    await u.view.until(() => painted(u.canvas()) && u.canvas() !== c, 'a fresh thumbnail once shown');
    await u.ready();
    assert.equal(u.asks().length, asked + 1, 'ONE fresh ask: held frames are never replayed');
    assert.deepEqual([u.canvas().dataset.frame, shows(u.canvas(), 0), u.box().dataset.gif], ['0', true, 'playing']);
    await u.fire(gifDelays[0], 'playing again');
    assert.ok(shows(u.canvas(), 1));
  } finally { await teardown(a); }
});

for (const [condition, apply, lift] of [
  ['the window is minimized in the main process (the page still reports visible)', (a) => a.protection.windowHidden(true), (a) => a.protection.windowHidden(false)],
  ['the screen locks', (a) => a.protection.screenLocked(true), (a) => a.protection.screenLocked(false)]]) {
  test(`AC2 when ${condition}: the 1 s protection tick's protected answer clears the playing canvas (a separate path from the hidden page) and the player drops its frames; lifted, it is asked again`, async () => {
    const a = await attachmentsFixture();
    try {
      const u = await received(a), c = u.canvas(), asked = u.asks().length;
      apply(a);
      await u.tickUntil(() => c.parentNode === null, 'cleared on the protected answer');
      await u.view.until(() => u.box().dataset.gif === undefined, 'the player dropped its frames once its canvas left');
      assert.deepEqual([c.width, c.bitmap.every((v) => v === 0), u.frameTimers().length, u.box().dataset.gif, u.button()], [0, true, 0, undefined, null]);
      lift(a);
      await u.tickUntil(() => painted(u.canvas()), 'repainted after protection lifted');
      await u.ready();
      assert.equal(u.asks().length, asked + 1, 'a fresh ask');
    } finally { await teardown(a); }
  });
}

test('AC2 reduced motion (the OS signal): nothing autoplays on load or receive, the first frame stays still with Play; a script-made click starts nothing; only the user\'s Play animates', async () => {
  const a = await attachmentsFixture();
  try {
    const u = await received(a, { reducedMotion: true }), c = u.canvas();
    assert.deepEqual([u.box().dataset.gif, u.frameTimers().length, c.dataset.frame, shows(c, 0), u.button().textContent], ['paused', 0, '0', true, 'Play']);
    await u.tickUntil(() => u.view.calls.filter((x) => x.channel === 'messages.open').length >= 2, 'a re-derive passed');
    assert.deepEqual([u.frameTimers().length, shows(c, 0)], [0, true], 'a re-derive autoplays nothing either');
    u.button().click();
    assert.equal(u.frameTimers().length, 0, 'untrusted: nothing');
    u.button().dispatch('click', { isTrusted: true });
    assert.equal(u.box().dataset.gif, 'playing');
    await u.fire(gifDelays[0], 'the user asked for it');
    assert.ok(shows(c, 1));
  } finally { await teardown(a); }
});

test('AC2 reduced motion turned on mid-play stops the frame timer at once (pixels frozen); turning it off starts nothing on its own', async () => {
  const a = await attachmentsFixture();
  try {
    const u = await received(a), c = u.canvas();
    await u.fire(gifDelays[0], 'frame 1');
    u.view.setMedia('(prefers-reduced-motion: reduce)', true);
    assert.deepEqual([u.frameTimers().length, u.box().dataset.gif, shows(c, 1)], [0, 'paused', true]);
    u.view.setMedia('(prefers-reduced-motion: reduce)', false);
    assert.equal(u.frameTimers().length, 0, 'no unintended autoplay');
  } finally { await teardown(a); }
});

test('AC2 multi-chat preview: a GIF moved out of the active #transcript stops there (still frame, no control, no timer); handed back it is asked again and plays', async () => {
  const a = await attachmentsFixture();
  try {
    const u = await received(a), c = u.canvas(), message = u.message(), asked = u.asks().length;
    await u.fire(gifDelays[0], 'frame 1');
    // The message node now lives outside #transcript, as multichat.js keep() moves it into a preview column's log.
    u.view.by('composer-note').appendChild(message);
    const box = (message.className === 'msg-own' ? message : message.children[0]).children[2];
    await u.view.until(() => box.dataset.gif === undefined, 'the player stopped outside the active transcript');
    assert.deepEqual([u.frameTimers().length, box.children.some((k) => k.className === 'msg-gif-play'), shows(c, 1)], [0, false, true], 'inert, on its still frame');
    u.t.appendChild(message);
    await u.ready();
    assert.equal(u.asks().length, asked + 1, 'handed back: one fresh ask');
    assert.deepEqual([c.dataset.frame, u.box().dataset.gif], ['0', 'playing']);
    const multichat = await readFile(new URL('../src/renderer/multichat.js', import.meta.url), 'utf8');
    assert.match(multichat, /n\.className === 'msg-gif-play'/, 'a control still present in a preview is inert there too');
  } finally { await teardown(a); }
});

test('AC1 drop and paste: a GIF dropped on the conversation and one pasted into the composer are relayed through FileReader and arrive at Alice sanitized', async () => {
  const a = await attachmentsFixture();
  try {
    const view = await loadSearchUi(a, { composer: true, gif: true });
    a.view = view;
    await view.rendered(1);
    const node = view.by('composer'), loads = view.signals.transcript.length;
    view.row(ALICE).click();
    await view.until(() => view.signals.transcript.length > loads, 'chat opened');
    assert.equal(view.drop(view.by('transcript'), [view.file('drop.gif', 'image/gif', animatedGif())]).defaultPrevented, true);
    await view.until(() => node.dataset.attachments === '1', 'the dropped GIF answered');
    assert.equal(view.paste([view.file('paste.gif', 'image/gif', animatedGif())]).defaultPrevented, true);
    await view.until(() => node.dataset.attachments === '2', 'the pasted GIF answered');
    await a.settled('both sent');
    const got = await a.peerReceives(a.f.device(alice, 1));
    assert.deepEqual(got.map((g) => [g.doc.attachments[0].fileName, g.doc.attachments[0].contentType, gifMetadataIn(g.plaintext).length, g.plaintext.equals(animatedGif({ metadata: false }))]),
      [['drop.gif', 'image/gif', 0, true], ['paste.gif', 'image/gif', 0, true]]);
  } finally { await teardown(a); }
});

test('the theme: Play / Pause takes the file block\'s button rule (workspace.css, tokens only), and index.html loads gif.js after viewer.js', async () => {
  const css = await readFile(new URL('../src/renderer/workspace.css', import.meta.url), 'utf8');
  const html = await readFile(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  const rules = css.match(/^[^\n]*\.msg-gif-play[^\n]*$/gm) ?? [];
  assert.ok(rules.length >= 3, String(rules.length));
  for (const rule of rules) assert.doesNotMatch(rule, /#[0-9a-f]{3,8}\b|rgba?\(|\d+px/i, `no literal color or size: ${rule}`);
  assert.match(html, /<script src="\.\/viewer\.js" defer><\/script><script src="\.\/gif\.js" defer><\/script><script src="\.\/preview\.js" defer><\/script><script src="\.\/reactions\.js" defer><\/script><script src="\.\/pins\.js" defer><\/script><script src="\.\/delete\.js" defer><\/script><script src="\.\/toasts\.js" defer><\/script><\/head>/);
});

/** Many real downloaded GIFs, opened by search.js. Hooks install ONLY after download/thumbnail derivation completes. */
async function manyGifs(a, { count = 32, bytes = animatedGif(), beforeOpen = () => {} } = {}) {
  const view = await loadSearchUi(a, { composer: true, gif: true }); a.view = view;
  await view.rendered(1);
  const peer = a.f.device(alice, 1); await a.f.pairWith(peer);
  const frames = [];
  for (let i = 0; i < count; i++) frames.push(await a.f.frame(peer, a.peerUpload(typeof bytes === 'function' ? bytes(i) : bytes, { fileName: `${i}.gif`, contentType: 'image/gif', timestamp: a.h.clock.now - 1000 + i })));
  // Batches of 8: one deliver()'s 60 s settled() bound over all 32 downloads outran it in the loaded `npm test` run (6.6 s alone).
  for (let i = 0; i < frames.length; i += 8) await a.f.deliver(frames.slice(i, i + 8)); await a.settled('many GIFs downloaded');
  beforeOpen();
  const t = view.by('transcript'), loads = view.signals.transcript.length;
  view.row(ALICE).click(); await view.until(() => view.signals.transcript.length > loads, 'many GIF transcript opened');
  const nodes = () => t.children.filter((n) => n.dataset.kind === 'attachment');
  const box = (n) => (n.className === 'msg-own' ? n : n.children[0]).children[2];
  const canvases = () => nodes().map((n) => box(n).children.find((c) => c.className === 'msg-thumb')).filter(Boolean);
  const controls = () => nodes().flatMap((n) => box(n).children.filter((c) => c.className === 'msg-gif-play'));
  const loadsAsked = () => view.calls.filter((c) => c.channel === 'attachments.animation' && !JSON.parse(c.payload).cancel);
  const cancellations = () => view.calls.filter((c) => c.channel === 'attachments.animation' && JSON.parse(c.payload).cancel);
  await view.until(() => canvases().length === count, 'all real thumbnails painted');
  return { view, t, nodes, box, canvases, controls, loadsAsked, cancellations };
}

/** Replay independent platform allocations/zeroing and bridge invocation lifetimes, including disposed generations. */
function resourcePeaks(view, frameLength) {
  const loads = new Set(), frames = new Set();
  const peak = { loads: 0, players: 0, bytes: 0, committed: 0 };
  for (const e of view.gifResourceEvents) {
    if (e.kind === 'load') loads.add(e.ref);
    if (e.kind === 'settled') loads.delete(e.ref);
    if (e.array?.length === frameLength) {
      if (e.kind === 'allocate') frames.add(e.array);
      if (e.kind === 'zero') frames.delete(e.array);
    }
    const bytes = frames.size * frameLength;
    peak.loads = Math.max(peak.loads, loads.size); peak.players = Math.max(peak.players, frames.size);
    peak.bytes = Math.max(peak.bytes, bytes); peak.committed = Math.max(peak.committed, bytes + loads.size * 16 * 1_048_576);
  }
  return peak;
}

test('MSGR-11.130 R1 production scan admission: thirty-two thumbnails issue only two unresolved loads before storage/decryption', async () => {
  const a = await attachmentsFixture(), storage = heldBoundary('renderer GIF storage');
  try {
    const u = await manyGifs(a, { beforeOpen: () => { a.reads.peak = 0; a.reads.beforeRead = (id) => storage.enter(id); } });
    await storage.reached(2);
    assert.deepEqual([u.loadsAsked().length, a.reads.active, storage.entries.length, u.controls().length], [2, 2, 2, 0]);
    assert.ok(u.canvases().every((c) => shows(c, 0)), 'every deferred thumbnail still shows its measured first frame');
    storage.release(); await u.view.idle();
    assert.deepEqual([u.controls().length, u.loadsAsked().length, a.reads.peak], [8, 8, 2]);
    const peaks = resourcePeaks(u.view, 192);
    assert.deepEqual([peaks.loads, peaks.players], [2, 8]);
    assert.ok(peaks.committed <= 32 * 1_048_576, 'actual frame allocations plus unresolved-call reservations');
  } finally { storage.release(); await teardown(a); }
});

test('MSGR-11.130 R2 retained-player budget: eight small frame buffers, no rescan churn; disposal zeroes buffers and refills capacity', async () => {
  const a = await attachmentsFixture();
  try {
    const u = await manyGifs(a); await u.view.idle();
    const frames = () => u.view.rgbaAllocations.filter((b) => b.length === 192);
    const live = () => frames().filter((b) => b.some((v) => v !== 0));
    assert.deepEqual([u.controls().length, live().length, live().reduce((n, b) => n + b.length, 0)], [8, 8, 8 * 192]);
    const first = u.nodes().slice(0, 8), old = live();
    // A transcript mutation delivers the actual observer, then idle waits for every continuation it started.
    u.t.dataset.thumbs = 'rescan'; await u.view.idle();
    assert.equal(u.loadsAsked().length, 8, 'stable first-eight policy; no evictions or repeated loads');
    for (const n of first) u.view.by('composer-note').appendChild(n);
    await u.view.until(() => u.loadsAsked().length === 16, 'freed player slots refilled'); await u.view.idle();
    assert.ok(old.every((b) => b.every((v) => v === 0)), 'discarded renderer allocations erased');
    assert.deepEqual([u.controls().length, live().length], [8, 8]);
    u.view.setHidden(true); await u.view.idle();
    assert.equal(live().length, 0, 'hide zeroes every retained frame');
    assert.equal(resourcePeaks(u.view, 192).players, 8, 'peak retention remains bounded during refill');
  } finally { await teardown(a); }
});

test('MSGR-11.130 R2 frame-byte budget: valid near-16-MiB production worker results stop at two players, independently of the player count', async () => {
  const a = await attachmentsFixture();
  try {
    const u = await manyGifs(a, { count: 4, bytes: nearBudgetGif() }); await u.view.idle();
    const size = 163 * 160 * 160 * 4, frames = u.view.rgbaAllocations.filter((b) => b.length === size);
    assert.deepEqual([u.loadsAsked().length, u.controls().length, frames.length], [2, 2, 2]);
    assert.ok(frames.every((b) => b.some((v) => v !== 0)));
    assert.ok(frames.reduce((n, b) => n + b.byteLength, 0) <= 32 * 1_048_576);
    const peaks = resourcePeaks(u.view, size);
    assert.deepEqual([peaks.loads, peaks.players, peaks.bytes], [2, 2, 2 * size]);
    assert.ok(peaks.committed <= 32 * 1_048_576, 'reservation budget enforced at every load/allocation/zero event');
    assert.deepEqual(u.canvases().slice(0, 2).map((c) => [c.width, c.height, Array.from(c.bitmap.subarray(0, 4))]),
      [[160, 160, [0xe0, 0x20, 0x20, 255]], [160, 160, [0xe0, 0x20, 0x20, 255]]]);
    u.view.setHidden(true); await u.view.idle();
    assert.ok(frames.every((b) => b.every((v) => v === 0)));
  } finally { await teardown(a); }
});

test('MSGR-11.130 R3 actual visibility handler: fifty pending hide/show transitions cancel decoder waiters without multiplying worker submissions', async () => {
  const a = await attachmentsFixture(), worker = heldBoundary('visibility held frame worker');
  try {
    const u = await manyGifs(a, { count: 8, beforeOpen: () => {
      a.mediaWorker.state.beforeReply = (r) => r.purpose === 'frames' ? worker.enter(r) : undefined;
    } });
    await worker.reached();
    const old = u.canvases().map((c) => ({ c, paints: c.paints }));
    for (let generation = 0; generation < 50; generation++) {
      u.view.setHidden(true);
      const asks = u.loadsAsked().length;
      // search.js removes the canvases synchronously; an acknowledged production cancellation is an independent barrier.
      const cancellations = u.cancellations();
      assert.ok(cancellations.length > 0);
      await a.call('attachments.animation', { ...JSON.parse(cancellations.at(-1).payload) });
      assert.equal(u.loadsAsked().length, asks, 'hidden pages issue no new loads');
      u.view.setHidden(false);
      await u.view.until(() => u.canvases().length === 8, `generation ${generation}: fresh thumbnails`);
      assert.equal(worker.entries.length, 1, 'one active decode drains; cancelled FIFO jobs never post');
    }
    worker.release(); await u.view.idle(); await a.attachments.settled();
    assert.equal(u.controls().length, 8, 'current generation resumes');
    for (const { c, paints } of old) assert.deepEqual([c.parentNode, c.paints, c.bitmap.every((v) => v === 0)], [null, paints, true], 'old canvas cannot repaint');
    assert.equal(a.mediaWorker.state.spawned, 1, 'visibility cancellation does not replace the worker');
    const peaks = resourcePeaks(u.view, 192);
    assert.ok(peaks.loads <= 2 && peaks.players <= 8 && peaks.committed <= 32 * 1_048_576, 'peaks include all fifty disposed generations');
  } finally { worker.release(); await teardown(a); }
});

test('MSGR-11.130 R4 late ready replies after hide/show, removal and preview movement cannot allocate frames or resurrect discarded players', async () => {
  const a = await attachmentsFixture(), replies = heldBoundary('late ready bridge replies');
  const call = a.call; let held = 0, intercept = true;
  a.call = async (channel, payload) => {
    const answer = await call(channel, payload);
    if (intercept && channel === 'attachments.animation' && !payload.cancel && answer.state === 'ready' && held++ < 2) await replies.enter(answer);
    return answer;
  };
  try {
    const u = await manyGifs(a, { count: 8 }); await replies.reached(2);
    const old = u.canvases().slice(0, 2).map((c) => ({ c, paints: c.paints }));
    const moved = u.nodes()[0], removed = u.nodes()[1];
    u.view.by('composer-note').appendChild(moved); removed.remove();
    u.view.setHidden(true); u.view.setHidden(false);
    await u.view.until(() => u.canvases().length === 6, 'fresh current-generation thumbnails');
    assert.equal(u.loadsAsked().length, 2, 'unresolved reply reservations survive disposal');
    intercept = false; replies.release(); await u.view.idle();
    assert.equal(u.controls().length, 6);
    assert.equal(u.view.rgbaAllocations.filter((b) => b.length === 192).length, 6, 'obsolete ready replies rejected before base64 allocation');
    for (const { c, paints } of old) assert.equal(c.paints, paints, 'no late paint');
    assert.equal(u.box(moved).children.some((c) => c.className === 'msg-gif-play'), false, 'preview has no control');
  } finally { replies.release(); await teardown(a); }
});

test('MSGR-11.130 R4 removing just a retained canvas releases its frames/control/timer; returning it starts a fresh player', async () => {
  const a = await attachmentsFixture();
  try {
    const u = await received(a), c = u.canvas(), frames = u.view.rgbaAllocations.find((b) => b.length === 192);
    c.remove();
    await u.view.until(() => u.box().dataset.gif === undefined, 'canvas subtree departure disposes player');
    await u.view.idle();
    assert.deepEqual([frames.every((v) => v === 0), u.button(), u.frameTimers().length], [true, null, 0]);
    const paints = c.paints;
    u.box().appendChild(c); await u.ready();
    assert.equal(u.asks().length, 2);
    assert.deepEqual([c.paints, c.dataset.frame, shows(c, 0)], [paints + 1, '0', true]);
  } finally { await teardown(a); }
});

test('MSGR-11.130 R2 off-size/oversized ready answers are rejected before base64 frame allocation', async () => {
  const a = await attachmentsFixture(), call = a.call;
  let corrupt = 0;
  a.call = async (channel, payload) => {
    const answer = await call(channel, payload);
    if (channel !== 'attachments.animation' || answer.state !== 'ready') return answer;
    // Independently corrupt a production reply after the dispatcher: neither shape can consume a frame reservation.
    return ++corrupt % 2 === 0 ? { ...answer, rgba: answer.rgba + 'AAAA' }
      : { ...answer, width: 160, height: 160, frames: 500, delays: new Array(500).fill(100).join(' ') };
  };
  try {
    const u = await manyGifs(a, { count: 4 }); await u.view.idle();
    assert.equal(u.loadsAsked().length, 4);
    assert.equal(u.controls().length, 0);
    assert.ok(u.view.rgbaAllocations.every((b) => b.length === 64), 'only the stored thumbnail buffers were allocated');
    assert.ok(u.canvases().every((c) => shows(c, 0)), 'still thumbnails preserved');
  } finally { await teardown(a); }
});

// MSGR-11.151-DESKTOP: scrolling the transcript walks nothing (admission ignores the viewport); capacity refills still re-scan.
// Measured on the file block's `children` reads: only gif.js's scan reads them on a scroll (transcript.js reads row geometry).
// Pre-fix red run: fixtures/gif/prefix-red-msgr-11-151.mjs -> retained/msgr-11-151-prefix-red.log.
const countWalks = (box) => {
  let kids = box.children, walks = 0;
  Object.defineProperty(box, 'children', { configurable: true, enumerable: true, get() { walks++; return kids; }, set(v) { kids = v; } });
  return () => walks;
};

test('MSGR-11.151 scroll: fifty scroll events on the active #transcript walk no row and ask nothing; a transcript mutation still re-scans and re-admits', async () => {
  const a = await attachmentsFixture();
  try {
    const u = await received(a); await u.view.idle();
    const walks = countWalks(u.box()), asked = u.asks().length;
    for (let i = 0; i < 50; i++) u.t.dispatch('scroll');
    await u.view.idle();
    assert.deepEqual([walks(), u.asks().length], [0, asked], 'no transcript walk and no ask per scroll');
    // Positive control: a production refill trigger (the MutationObserver on #transcript) still walks the rows.
    u.t.dataset.thumbs = 'rescan'; await u.view.idle();
    assert.ok(walks() > 0, 'the observer re-scanned');
    // ... and re-admits a canvas that left and returned (a fresh player through the same scan).
    const c = u.canvas(); c.remove();
    await u.view.until(() => u.box().dataset.gif === undefined, 'the departed canvas dropped its player');
    u.box().appendChild(c); await u.ready();
    assert.equal(u.asks().length, asked + 1, 'refill admitted one fresh ask');
  } finally { await teardown(a); }
});

// MSGR-11.101-DESKTOP: pause intent across recreated players, single-frame stills, one shared button style.
// Pre-fix red run: fixtures/gif/prefix-red-controls.mjs -> retained/prefix-red-controls.log.
/** A user-paused player recreated: asked once more, paused on frame 0 with Play, no timer; a script click changes nothing. */
const stillPaused = async (u, asked, name) => {
  await u.ready(); await u.view.idle();
  assert.deepEqual([u.asks().length, u.box().dataset.gif, u.frameTimers().length, u.canvas().dataset.frame, shows(u.canvas(), 0), u.button().textContent],
    [asked + 1, 'paused', 0, '0', true, 'Play'], `${name}: the pause intent outlived the player`);
  u.button().click();
  assert.deepEqual([u.box().dataset.gif, u.frameTimers().length], ['paused', 0], `${name}: a script-made click resumes nothing`);
};
const hideShow = async (u) => {
  const c = u.canvas(); u.view.setHidden(true); u.view.setHidden(false);
  await u.view.until(() => painted(u.canvas()) && u.canvas() !== c, 'a fresh thumbnail once shown');
};

test('MSGR-11.101 R1 hidden page: a GIF the user paused stays paused when its player is recreated; only a trusted Play resumes it (then hide / show autoplays again)', async () => {
  const a = await attachmentsFixture();
  try {
    const u = await received(a);
    await u.fire(gifDelays[0], 'frame 1');
    u.button().dispatch('click', { isTrusted: true });
    const asked = u.asks().length;
    await hideShow(u);
    await stillPaused(u, asked, 'shown again');
    u.button().dispatch('click', { isTrusted: true }); assert.equal(u.box().dataset.gif, 'playing', 'the user asked for it');
    await u.fire(gifDelays[0], 'resumed');
    assert.ok(shows(u.canvas(), 1));
    await hideShow(u); await u.ready();
    assert.deepEqual([u.box().dataset.gif, u.frameTimers().length], ['playing', 1], 'control: Play cleared the intent, so it autoplays');
  } finally { await teardown(a); }
});

test('MSGR-11.101 R1 control: a finite loop that ended on its own timer is not a pause; recreated after hide / show it autoplays', async () => {
  const a = await attachmentsFixture();
  try {
    const u = await received(a, { bytes: animatedGif({ loop: 1 }) });
    for (let round = 0; round < 2; round++) for (const [k, ms] of gifDelays.entries()) await u.fire(ms, `round ${round} frame ${k}`);
    assert.deepEqual([u.box().dataset.gif, u.frameTimers().length], ['paused', 0], 'stopped by timer expiry');
    await hideShow(u); await u.ready();
    assert.deepEqual([u.box().dataset.gif, u.frameTimers().length, u.canvas().dataset.frame], ['playing', 1, '0']);
  } finally { await teardown(a); }
});

test('MSGR-11.101 R2 multi-chat hand-back: a GIF the user paused, moved into a preview and handed back, stays paused until a trusted Play; an unpaused one plays when handed back', async () => {
  const a = await attachmentsFixture();
  try {
    const u = await received(a), message = u.message(), box = u.box();
    const handBack = async () => {
      u.view.by('composer-note').appendChild(message);
      await u.view.until(() => box.dataset.gif === undefined, 'the player stopped outside the active transcript');
      u.t.appendChild(message);
    };
    u.button().dispatch('click', { isTrusted: true });
    const asked = u.asks().length;
    await handBack();
    await stillPaused(u, asked, 'handed back');
    u.button().dispatch('click', { isTrusted: true });
    await u.fire(gifDelays[0], 'resumed');
    assert.ok(shows(u.canvas(), 1));
    await handBack(); await u.ready();
    assert.deepEqual([u.box().dataset.gif, u.frameTimers().length], ['playing', 1], 'control: never re-paused, it plays when handed back');
  } finally { await teardown(a); }
});

test('MSGR-11.101 R3 a single-frame GIF is a painted still: no Play / Pause, no frame timer, no data-gif; the adjacent animated GIF\'s control still works', async () => {
  const a = await attachmentsFixture();
  try {
    const u = await manyGifs(a, { count: 2, bytes: (i) => (i === 0 ? stillGif() : animatedGif()) });
    const [still, moving] = u.nodes().map((n) => u.box(n)), canvas = (b) => b.children.find((c) => c.className === 'msg-thumb');
    const button = (b) => b.children.find((c) => c.className === 'msg-gif-play') ?? null, frameTimers = () => u.view.timers.filter((x) => gifDelays.includes(x.ms));
    await u.view.until(() => canvas(still).dataset.frame === '0' && moving.dataset.gif === 'playing', 'both players answered'); await u.view.idle();
    const rows = [frameColors[0], frameColors[0], frameColors[2], frameColors[2]], expected = Buffer.alloc(32);
    for (let p = 0; p < 8; p++) { expected.set(rows[p % 4], p * 4); expected[p * 4 + 3] = 255; }
    const c = canvas(still); assert.deepEqual([c.width, c.height, Buffer.from(c.bitmap).equals(expected)], [4, 2, true], 'measured: the one frame painted');
    // Booleans and counts only: a DOM node in a failed deepEqual would be inspected whole.
    assert.deepEqual([button(still) !== null, still.dataset.gif, frameTimers().length], [false, undefined, 1], 'no control or loop for one frame (the one timer is the animated GIF\'s)');
    button(moving).dispatch('click', { isTrusted: true });
    assert.deepEqual([moving.dataset.gif, frameTimers().length], ['paused', 0]);
    button(moving).dispatch('click', { isTrusted: true });
    assert.deepEqual([moving.dataset.gif, frameTimers().length, button(moving).textContent], ['playing', 1, 'Pause']);
  } finally { await teardown(a); }
});

test('MSGR-11.101 R4 the file block\'s buttons and Play / Pause share ONE base, :focus-visible and .msg-own :focus-visible definition', async () => {
  const css = await readFile(new URL('../src/renderer/workspace.css', import.meta.url), 'utf8');
  const count = (re) => (css.match(re) ?? []).length;
  assert.deepEqual([count(/^\.msg-file-action, \.msg-gif-play \{ min-width: var\(--size-control\); height: var\(--size-control\);/gm),
    count(/^\.msg-file-action:focus-visible, \.msg-gif-play:focus-visible \{/gm), count(/^\.msg-own \.msg-file-action:focus-visible, \.msg-own \.msg-gif-play:focus-visible \{/gm)],
  [1, 1, 1], 'each shared rule exactly once');
  assert.equal(count(/^(\.msg-own )?\.msg-(file-action|gif-play)(:focus-visible)? \{/gm), 0, 'no standalone duplicate of either button\'s rules');
});
