// MSGR-14.14-DESKTOP through the production UI: the verbatim ui.js + chats.js + search.js + transcript.js + compose.js + view-once.js
// (fixtures/chats/chats-ui.mjs `viewOnce: true`, whose canvas models one bitmap per canvas that a width or height write resets),
// answered through the production dispatcher by the REAL attachment path, view-once service, media worker code and media protection
// (fixtures/view-once/harness.mjs, over a CONTROLLED policy that allows the mac host: a fixture, never certification). Assertions are
// MEASURED: the painted bitmap byte for byte against the fixtures' own pixel function, the canvas size, the focused node and which
// viewOnce.* asks were made. Every wait is on a named signal (#view-once data-state per step, the protection tick's armed timer);
// time only moves on tick(). Timer expiry (the 250 ms protection tick) and an explicit stop (Close / Escape) are asserted apart.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pngFixture, pngPixel, pngSize } from './fixtures/attachments/exif-fixtures.mjs';
import { loadSearchUi } from './fixtures/search/search-ui.mjs';
import { baseline, viewOnceFixture } from './fixtures/view-once/harness.mjs';
import { macHost } from './fixtures/protection/hosts.mjs';

const ALICE = 'Alice Liddell';
const pngBytes = () => Buffer.from(Array.from({ length: pngSize.height }, (_, y) => Array.from({ length: pngSize.width }, (_, x) => pngPixel(x, y))).flat(2));
const renderer = (name) => readFile(new URL(`../src/renderer/${name}`, import.meta.url), 'utf8');

/** Alice's chat open with `n` view-once photos received; the tiles and the dialog. */
async function tiles(v, n = 1, options = {}) {
  const view = await loadSearchUi(v, { composer: true, viewOnce: true });
  v.view = view;
  assert.equal(view.viewOnceLoaded, true, 'the production script loaded');
  await view.rendered(1);
  const refs = [];
  for (let i = 0; i < n; i++) refs.push(await v.receiveViewOnce(pngFixture(), { fileName: `secret-${i}.png`, ...options }));
  const loads = view.signals.transcript.length;
  view.row(ALICE).click();
  await view.until(() => view.signals.transcript.length > loads, 'chat opened');
  const t = view.by('transcript'), dialog = view.by('view-once'), canvas = view.by('view-once-canvas');
  const box = (m) => (m.className === 'msg-own' ? m : m.children[0]).children.find((c) => c.className === 'msg-file');
  const tile = (i) => { const m = t.children.filter((c) => c.dataset.kind === 'viewOnce')[i], b = box(m); return { m, b, open: b.children.find((c) => c.dataset.action === 'open'), said: b.children[2], name: b.children[0] }; };
  const steps = () => view.signals.viewOnce.length;
  const stepAfter = async (k, name) => { await view.until(() => steps() > k, name); return view.signals.viewOnce[k]; };
  const asks = (channel) => view.calls.filter((c) => c.channel === channel).map((c) => JSON.parse(c.payload).messageRef);
  const tick = async (k, name) => { await view.until(() => view.timers.length > 0, `${name}: tick armed`); view.tick(); return stepAfter(k, name); };
  return { view, t, dialog, canvas, tile, steps, stepAfter, asks, tick, refs, retry: view.by('view-once-retry'), close: view.by('view-once-close') };
}
/** A trusted click on `node`, then the dialog's next step. */
async function click(u, node) { const k = u.steps(); node.dispatch('click', { isTrusted: true }); return u.stepAfter(k, 'dialog step after the click'); }
/** The view's own teardown waits on the renderer's last answered bridge call (bounded, named) before the store goes. */
async function teardown(v) { try { await v.view?.idle(); } finally { await v.cleanup(); } }

test('MSGR-14.14 UI the tile is generic: the label, "View once", an Open button, and NO thumbnail canvas (the main process never offers one)', async () => {
  const v = await viewOnceFixture();
  try {
    const u = await tiles(v), { b, open, said, name } = u.tile(0);
    assert.deepEqual([name.textContent, said.textContent, open.hidden, open.textContent, b.dataset.state], ['Photo', 'View once', false, 'Open', 'unopened']);
    assert.deepEqual(b.children.filter((c) => c.className === 'msg-thumb'), [], 'no thumbnail canvas');
    assert.equal(u.view.calls.some((c) => c.channel === 'attachments.thumbnail'), false, 'not even asked for one');
    assert.deepEqual([u.dialog.hidden, u.dialog.getAttribute('role'), u.dialog.getAttribute('aria-modal'), u.dialog.dataset.state], [true, 'dialog', 'true', 'closed']);
  } finally { await teardown(v); }
});

test('MSGR-14.14 UI a trusted click on Open asks viewOnce.open ONCE by the opaque ref and paints the exact pixels; untrusted clicks ask nothing', async () => {
  const v = await viewOnceFixture();
  try {
    const u = await tiles(v), { open } = u.tile(0);
    open.dispatch('click'); open.click(); u.tile(0).b.dispatch('click');
    assert.deepEqual([u.asks('viewOnce.open'), u.dialog.hidden, u.steps()], [[], true, 0], 'nothing asked, nothing shown');
    const step = await click(u, open);
    assert.deepEqual([step.state, step.open, step.canvas, step.retry], ['shown', true, [pngSize.width, pngSize.height], false]);
    assert.ok(Buffer.from(u.canvas.bitmap).equals(pngBytes()), 'the measured bitmap is the fixture\'s own pixels, byte for byte');
    assert.deepEqual(u.asks('viewOnce.open'), u.refs, 'one ask, by the message\'s opaque ref');
    assert.equal(u.view.focused(), u.close, 'focus moves into the dialog');
    const source = (await renderer('view-once.js')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(source, /createObjectURL|data:image|\.src\s*=|innerHTML|fetch\(|localStorage|sessionStorage|indexedDB|caches\b|Blob\b/, 'no image URL, network, cache or storage');
    assert.deepEqual([...new Set([...source.matchAll(/invoke\('([^']+)'/g)].map((m) => m[1]))].sort(), ['viewOnce.open', 'viewOnce.status']);
  } finally { await teardown(v); }
});

test('MSGR-14.14 UI Close zeroes and drops the bitmap and the tile reads Opened; the opened tile never asks viewOnce.open again, only viewOnce.status', async () => {
  const v = await viewOnceFixture();
  try {
    const u = await tiles(v);
    await click(u, u.tile(0).open);
    const k = u.steps();
    u.dialog.dispatch('keydown', { key: 'Escape' });
    const step = await u.stepAfter(k, 'closed by Escape');
    assert.deepEqual([step.state, step.open, u.canvas.width, u.canvas.height, u.canvas.hidden], ['closed', false, 0, 0, true]);
    assert.ok(u.canvas.bitmap === null || u.canvas.bitmap.every((b) => b === 0), 'the bitmap is cleared');
    const after = u.tile(0);
    assert.deepEqual([after.said.textContent, after.open.hidden, after.b.dataset.state], ['Opened', true, 'opened']);
    const j = u.steps();
    after.b.dispatch('click', { isTrusted: true });
    const again = await u.stepAfter(j, 'status of the opened tile');
    assert.equal(again.state, 'consumed');
    assert.match(again.note, /already been opened/);
    assert.deepEqual([u.asks('viewOnce.open').length, u.asks('viewOnce.status').length], [1, 1], 'ONE open ever; the second activation asked only the status');
    assert.equal(u.canvas.hidden, true, 'no picture');
  } finally { await teardown(v); }
});

test('MSGR-14.14 UI the main process\'s no-payload view-once:clear closes the dialog and zeroes the bitmap in the SAME task (lock / unlink)', async () => {
  const v = await viewOnceFixture();
  try {
    const u = await tiles(v);
    await click(u, u.tile(0).open);
    assert.equal(u.canvas.hidden, false);
    const before = u.steps();
    u.view.fire('view-once:clear');
    assert.deepEqual([u.dialog.hidden, u.canvas.width, u.canvas.height, u.canvas.hidden, u.dialog.dataset.state], [true, 0, 0, true, 'protected'], 'closed synchronously, no poll away');
    assert.equal(u.steps(), before + 1);
    assert.equal(u.tile(0).said.textContent, 'Opened', 'the picture crossed, so the tile is spent');
    const preload = await renderer('../preload/preload.cjs'), compose = await readFile(new URL('../src/main/view-once-compose.ts', import.meta.url), 'utf8');
    assert.doesNotMatch(preload, /ipcRenderer\.(on|once|send)|view-once:clear/, 'the workspace preload gains no listener, route or port for the signal');
    assert.match(compose, /export const clearScript = "document\.dispatchEvent\(new Event\('view-once:clear'\)\)";/, 'main runs ONE fixed literal in the page: no data in, none out');
    assert.equal([...compose.matchAll(/executeJavaScript\(/g)].length, 2, 'the port type and its one call, both of the constant');
    assert.match(compose, /executeJavaScript\(clearScript\)/);
  } finally { await teardown(v); }
});

test('MSGR-14.14 UI hidden ALONE closes it at once; locked ALONE and unlinked ALONE close it on the 250 ms protection tick (the backstop), each its own case', async () => {
  for (const [name, apply] of [['hidden', (u) => u.view.setHidden(true)], ['locked', (u, v) => v.protection.screenLocked(true)], ['unlinked', (u, v) => { v.links.closed = true; }]]) {
    const v = await viewOnceFixture();
    try {
      const u = await tiles(v);
      await click(u, u.tile(0).open);
      assert.ok(u.view.timers.some((t) => t.ms === 250), 'the 250 ms tick is armed while a picture shows');
      const k = u.steps();
      apply(u, v);
      if (name === 'hidden') assert.deepEqual([u.dialog.hidden, u.canvas.width, u.dialog.dataset.state], [true, 0, 'protected'], 'visibilitychange needs no tick');
      else {
        assert.equal(u.dialog.hidden, false, 'nothing closes it until the tick asks');
        const step = await u.tick(k, `${name} tick`);
        assert.deepEqual([step.state, step.open, step.canvas], ['protected', false, null]);
        assert.equal(u.canvas.width, 0);
      }
      assert.equal(u.asks('viewOnce.status').filter((r) => r === '').length >= (name === 'hidden' ? 0 : 1), true, 'the tick is the protection-only form');
    } finally { await teardown(v); }
  }
});

test('MSGR-14.14 UI the production policy\'s refusal is shown loudly with the main-process sentence, no picture, no Try again, nothing consumed', async () => {
  const v = await viewOnceFixture({ policy: baseline(macHost()) });
  try {
    const u = await tiles(v);
    const step = await click(u, u.tile(0).open);
    assert.deepEqual([step.state, step.open, step.canvas, step.retry], ['refused', true, null, false]);
    assert.match(step.note, /cannot confirm that view-once media is protected from screen capture/);
    assert.equal(v.consumeRecord(u.refs[0]), undefined);
    assert.equal(u.tile(0).said.textContent, 'View once', 'the tile still reads View once');
  } finally { await teardown(v); }
});

test('MSGR-14.14 UI an answer that consumed nothing offers Try again; a retry is a fresh ask and the picture then shows', async () => {
  const v = await viewOnceFixture();
  try {
    const u = await tiles(v);
    v.mediaWorker.state.fault = 'exit';
    const failed = await click(u, u.tile(0).open);
    assert.deepEqual([failed.state, failed.retry, failed.canvas], ['failed', true, null]);
    assert.match(failed.note, /Open it again to retry/);
    const shown = await click(u, u.retry);
    assert.deepEqual([shown.state, shown.retry, shown.canvas], ['shown', false, [pngSize.width, pngSize.height]]);
    assert.equal(u.asks('viewOnce.open').length, 2);
  } finally { await teardown(v); }
});

test('MSGR-14.14 UI the dialog is modal and keyboard-reachable: Tab stays inside, Escape closes, the page markup and style file are the reviewed ones', async () => {
  const v = await viewOnceFixture();
  try {
    const u = await tiles(v);
    await click(u, u.tile(0).open);
    const tab = u.dialog.dispatch('keydown', { key: 'Tab', target: u.close });
    assert.equal(tab.defaultPrevented, true);
    const html = await renderer('index.html'), css = await renderer('view-once.css'), lock = await renderer('screenshot-lock.css');
    assert.match(html, /<div id="view-once" class="view-once" role="dialog" aria-modal="true"/);
    assert.equal([...html.matchAll(/href="\.\/view-once\.css"/g)].length, 1);
    assert.equal([...html.matchAll(/src="\.\/view-once\.js" defer/g)].length, 1);
    assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|rgba?\(/, 'only existing tokens: no literal colour in the one style file');
    assert.match(lock, /body:has\(#columns\[data-whiteout="on"\]\) #view-once \{ visibility: hidden; \}/, 'a screenshot-protection cover hides the viewer like #viewer');
    assert.ok(html.indexOf('id="view-once"') > html.indexOf('id="columns"'), 'a fixed overlay after #columns: no column cover can sit above it');
    const csp = /Content-Security-Policy" content="([^"]*)"/.exec(html)?.[1] ?? '';
    assert.equal(csp, "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; media-src 'self' blob:; connect-src 'none'; base-uri 'none'; form-action 'none'", 'the CSP is exactly the pre-ticket one: this screen needs no source of its own');
  } finally { await teardown(v); }
});
