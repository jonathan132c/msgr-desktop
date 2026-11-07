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
import { attachmentsFixture } from './fixtures/attachments/harness.mjs';
import { animatedGif, framePixels, gifDelays, gifMetadataIn } from './fixtures/attachments/gif-fixtures.mjs';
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
  const asks = () => view.calls.filter((c) => c.channel === 'attachments.animation').map((c) => JSON.parse(c.payload).messageRef);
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

test('the theme: Play / Pause takes the file block\'s button rule (workspace.css, tokens only), and index.html loads gif.js last', async () => {
  const css = await readFile(new URL('../src/renderer/workspace.css', import.meta.url), 'utf8');
  const html = await readFile(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  const rules = css.match(/^[^\n]*\.msg-gif-play[^\n]*$/gm) ?? [];
  assert.ok(rules.length >= 3, String(rules.length));
  for (const rule of rules) assert.doesNotMatch(rule, /#[0-9a-f]{3,8}\b|rgba?\(|\d+px/i, `no literal color or size: ${rule}`);
  assert.match(html, /<script src="\.\/viewer\.js" defer><\/script><script src="\.\/gif\.js" defer><\/script><script src="\.\/preview\.js" defer><\/script><script src="\.\/reactions\.js" defer><\/script><script src="\.\/pins\.js" defer><\/script><script src="\.\/delete\.js" defer><\/script><\/head>/);
});
