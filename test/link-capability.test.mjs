// MSGR-12.6-DESKTOP AC1: a fresh code uses the specified URI with real ephemeral provisioning state, "Show a new code"
// invalidates the old code, and nothing secret is ever typed on (or sent to) the computer. Driven through the
// production flow, the production link boundary + dispatcher, and the production renderer script.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { decodeEnvelope, linkUri, parseLinkUri } from '../dist/main/link-codec.js';
import * as linkBoundaryModule from '../dist/main/link-boundary.js';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { staticLinkFlow } from '../dist/main/provisioning.js';
import { encodeQr, qrRows } from '../dist/main/qr.js';
import { freshStore, linkHarness, phoneEnvelope } from './fixtures/provisioning/flow.mjs';
import { drain, loadLinkUi } from './fixtures/provisioning/link-ui.mjs';

const { linkBoundary } = linkBoundaryModule;
const entry = 'file:///app/dist/renderer/index.html';
// Explicit arity, not a default parameter: an explicit `undefined` payload must reach the dispatcher as undefined.
const call = (handlers, channel, ...args) => dispatchCapability(handlers,
  { senderUrl: args.length > 1 ? args[1] : entry, entrypoint: entry, channel, payload: args.length > 0 ? args[0] : {} });
const uriShape = /^msgr:\/\/link\?address=[A-Za-z0-9_-]{22}&key=[A-Za-z0-9_-]{44}$/;

test('AC1: a fresh code is msgr://link?address=<provisioning address>&key=<base64url public key> over a REAL ephemeral key', async () => {
  const s = await freshStore();
  try {
    const h = linkHarness({ store: s.store });
    const shown = await h.flow.newCode();
    assert.equal(shown.state, 'waiting'); assert.match(shown.uri, uriShape);
    const scanned = parseLinkUri(shown.uri);
    assert.equal(scanned.address, h.channels[0].address, 'the address is the one the provisioning socket was given');
    assert.equal(scanned.key.length, 33); assert.equal(scanned.key[0], 0x05, 'a serialized libsignal Curve25519 public key');
    assert.ok(scanned.key.equals(h.keys[0].publicKey), 'the key is the native ephemeral key this code holds');
    const other = linkHarness({ store: s.store });
    assert.ok(!parseLinkUri((await other.flow.newCode()).uri).key.equals(scanned.key), 'not a constant: every flow draws a fresh key');
    other.flow.stop();
    assert.equal(shown.qr, qrRows(encodeQr(shown.uri)), 'the QR the screen paints is exactly this URI');
  } finally { await s.cleanup(); }
});
test('AC1: "Show a new code" CHANGES the address and key and discards the old code, which can no longer link', async () => {
  const s = await freshStore();
  try {
    const h = linkHarness({ store: s.store });
    const first = await h.flow.newCode();
    const stale = phoneEnvelope(first);
    const second = await h.flow.newCode();
    assert.equal(second.state, 'waiting'); assert.equal(second.reason, '', 'an explicit regeneration, not an expiry');
    const [a, b] = [parseLinkUri(first.uri), parseLinkUri(second.uri)];
    assert.notEqual(a.address, b.address, 'a new provisioning address'); assert.ok(!a.key.equals(b.key), 'a new ephemeral key');
    assert.notEqual(first.qr, second.qr);
    assert.equal(h.keys[0].discarded, true, 'the old private key is discarded'); assert.equal(h.channels[0].closed, true, 'the old socket is closed');
    assert.equal(h.keys[0].open(decodeEnvelope(stale.frame)), null, 'the old code cannot open even the envelope sealed for it');
    // The phone's envelope for the OLD code, relayed to the new code, cannot link.
    h.channels[1].deliver(stale.frame);
    const after = await h.flow.settled();
    assert.deepEqual({ state: after.state, reason: after.reason }, { state: 'failed', reason: 'invalid-envelope' });
    assert.equal(h.puts.length, 0); assert.equal(h.flow.context().state, 'unlinked');
  } finally { await s.cleanup(); }
});
test('AC1: an idle code that the server times out is reported as expired, distinct from an explicit new code', async () => {
  const s = await freshStore();
  try {
    const h = linkHarness({ store: s.store });
    await h.flow.newCode();
    h.channels[0].close();
    const after = await h.flow.settled();
    assert.deepEqual({ state: after.state, reason: after.reason, qr: after.qr }, { state: 'failed', reason: 'expired', qr: '' });
    assert.equal(h.keys[0].discarded, true);
    assert.equal(h.timers[0].cancelled, true, 'server-close expiry also cancels the desktop timer');
    const again = await h.flow.newCode();
    assert.equal(again.state, 'waiting', 'Show a new code recovers');
  } finally { await s.cleanup(); }
});
test('AC1: the link capabilities carry only state, reason and the public QR matrix through the production dispatcher', async () => {
  assert.deepEqual(Object.keys(linkBoundaryModule), ['linkBoundary']);
  for (const channel of ['link.status', 'link.newCode']) {
    assert.deepEqual(capabilities[channel].request, {}, `${channel}: the renderer sends nothing`);
    assert.deepEqual(capabilities[channel].response, { schemaVersion: 'number', state: 'string', reason: 'string', qr: 'string' });
  }
  const s = await freshStore();
  try {
    const h = linkHarness({ store: s.store });
    const handlers = linkBoundary(() => h.flow);
    assert.deepEqual(Object.keys(handlers), ['link.status', 'link.newCode']); assert.equal(Object.isFrozen(handlers), true);
    const before = await call(handlers, 'link.status');
    assert.deepEqual(before, { schemaVersion: 1, state: 'connecting', reason: '', qr: '' });
    const fresh = await call(handlers, 'link.newCode');
    assert.equal(fresh.state, 'waiting'); assert.equal(fresh.qr, h.flow.status().qr);
    const next = await call(handlers, 'link.newCode');
    assert.notEqual(next.qr, fresh.qr, 'the renderer sees the code change');
    for (const payload of [null, [], { code: 'x' }, { identityKeyPair: 'AA==' }, 'x', undefined]) {
      await assert.rejects(call(handlers, 'link.newCode', payload), /^Error: capability refused$/);
    }
    await assert.rejects(call(handlers, 'link.status', {}, 'https://evil.example/'), /^Error: capability refused$/);
    // After linking, the boundary still returns no secret: scan every response for the linked material.
    const phone = phoneEnvelope(h.flow.status());
    h.channels[1].deliver(phone.frame); await h.flow.settled();
    const linked = await call(handlers, 'link.status');
    assert.deepEqual(linked, { schemaVersion: 1, state: 'ready-for-initial-sync', reason: '', qr: '' });
    const ctx = h.flow.context();
    const text = JSON.stringify([before, fresh, next, linked]);
    for (const secret of [ctx.identityKeyPair().toString('base64'), ctx.identityKeyPair().toString('hex'), ctx.deviceAuth().password,
      phone.code, ctx.profileKey().toString('base64'), ctx.aci]) assert.ok(!text.includes(secret), 'no secret reaches the renderer');
  } finally { await s.cleanup(); }
});
test('AC1: an unconfigured build shows no code and makes no request', async () => {
  const handlers = linkBoundary(() => staticLinkFlow('unconfigured'));
  assert.deepEqual(await call(handlers, 'link.newCode'), { schemaVersion: 1, state: 'unconfigured', reason: '', qr: '' });
});
test('AC1: the link screen has no input of any kind; secrets are never typed on the computer', async () => {
  const html = await readFile(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  // The link screen itself has no input at all; the page's only input is the MSGR-16.15-DESKTOP diagnostics consent
  // checkbox, which cannot carry typed text.
  const linkScreen = html.slice(html.indexOf('<div class="link-layout">'), html.indexOf('<section class="diagnostics"'));
  assert.match(linkScreen, /id="link-new-code"/, 'the sliced region is the link screen');
  assert.doesNotMatch(linkScreen, /<input\b|<textarea\b|<select\b|contenteditable|<form\b/i);
  assert.deepEqual([...html.matchAll(/<input\b[^>]*>/gi)].map((m) => m[0]), ['<input type="checkbox" id="diagnostics-opt-in" disabled>']);
  assert.doesNotMatch(html, /<textarea\b|<select\b|contenteditable|<form\b/i);
  const ui = await readFile(new URL('../src/renderer/link.js', import.meta.url), 'utf8');
  assert.doesNotMatch(ui, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|fetch\(|XMLHttpRequest|WebSocket|keydown|keypress|'input'|prompt\(/);
  assert.deepEqual([...ui.matchAll(/invoke\('([^']+)', (\{\})\)/g)].map((m) => [m[1], m[2]]), [['link.status', '{}'], ['link.newCode', '{}']]);
  assert.match(ui, /^'use strict';\n/); assert.match(ui, /\n\(\(\) => \{\n[\s\S]*\n\}\)\(\);\n$/, 'wrapped: adds no global');
});
test('AC1: the production link screen paints the QR while waiting and Show a new code asks for a new one', async () => {
  const qr = qrRows(encodeQr(linkUri('A'.repeat(22), Buffer.concat([Buffer.of(5), Buffer.alloc(32, 9)]))));
  const ui = await loadLinkUi([{ state: 'waiting', reason: '', qr }, { state: 'waiting', reason: '', qr }]);
  await ui.rendered(1); await drain();
  assert.equal(ui.nodes['link-status'].textContent, 'Waiting for your phone');
  assert.equal(ui.nodes['link-qr-code'].hidden, false); assert.equal(ui.nodes['link-qr-placeholder'].hidden, true);
  const dark = qr.split('').filter((c) => c === '1').length;
  assert.equal(ui.painted.filter(([fill]) => fill === '#111A00').length, dark, 'one dark square per dark module');
  assert.equal(ui.nodes['link-new-code'].hidden, false);
  ui.click('link-new-code'); await ui.rendered(2);
  assert.deepEqual(ui.calls.map((c) => c.channel), ['link.status', 'link.newCode']);
  for (const [state, text] of [['connecting', 'Getting a code'], ['ready-for-initial-sync', 'Linked. Getting your chats ready.'],
    ['unconfigured', 'Linking is not configured for this build.']]) {
    const other = await loadLinkUi([{ state, reason: '', qr: '' }]);
    await other.rendered(1); await drain();
    assert.equal(other.nodes['link-status'].textContent, text, state); assert.equal(other.nodes['link-qr-code'].hidden, true, state);
  }
});
test('AC1: when secure storage failed, the screen offers no inert "Show a new code"; other failures keep it', async () => {
  const flow = staticLinkFlow('failed', 'store');
  assert.deepEqual(await flow.newCode(), flow.status(), 'the store-failed flow cannot show a new code');
  const store = await loadLinkUi([{ state: 'failed', reason: 'store', qr: '' }]);
  await store.rendered(1); await drain();
  assert.equal(store.nodes['link-status'].textContent, 'Secure storage on this computer is unavailable.');
  assert.equal(store.nodes['link-new-code'].hidden, true, 'no button that would do nothing');
  for (const reason of ['expired', 'network', 'device-limit']) {
    const ui = await loadLinkUi([{ state: 'failed', reason, qr: '' }, { state: 'waiting', reason: '', qr: '' }]);
    await ui.rendered(1); await drain();
    assert.equal(ui.nodes['link-new-code'].hidden, false, `${reason}: Show a new code stays offered`);
    assert.equal(ui.nodes['link-new-code'].disabled, false, `${reason}: Show a new code stays enabled`);
    ui.click('link-new-code'); await ui.rendered(2);
    assert.deepEqual(ui.calls.map((c) => c.channel), ['link.status', 'link.newCode'], reason);
  }
});
test('AC2: an encrypted commit failure keeps the working Show a new code recovery through the link screen', { timeout: 10_000 }, async (t) => {
  for (const failure of ['rejected', 'uncommitted']) await t.test(failure, async () => {
    const s = await freshStore();
    let h;
    try {
      let attempts = 0;
      const store = { get: (...args) => s.store.get(...args), put: async (...args) => {
        if (++attempts === 1) {
          if (failure === 'rejected') throw new Error('controlled encrypted commit failure');
          return; // A put that did not commit must also fail the flow's read-back check.
        }
        await s.store.put(...args);
      } };
      h = linkHarness({ store });
      const handlers = linkBoundary(() => h.flow);
      const first = await call(handlers, 'link.newCode');
      h.channels[0].deliver(phoneEnvelope(h.flow.status()).frame);
      await h.flow.settled();
      assert.deepEqual(await call(handlers, 'link.status'), { schemaVersion: 1, state: 'failed', reason: 'store-write', qr: '' });
      assert.equal(attempts, 1); assert.equal(h.puts.length, 1, 'the failure occurred after the server exchange');
      assert.equal(h.flow.context().state, 'unlinked', 'a failed commit never reports linked');
      const ui = await loadLinkUi([], { onInvoke: (channel) => call(handlers, channel) });
      await ui.rendered(1);
      assert.equal(ui.nodes['link-status'].textContent, 'Secure storage on this computer is unavailable.');
      assert.equal(ui.nodes['link-new-code'].hidden, false, 'a commit failure still offers recovery');
      assert.equal(ui.nodes['link-new-code'].disabled, false, 'recovery stays enabled');
      ui.click('link-new-code'); await ui.rendered(2);
      assert.deepEqual(ui.calls.map((c) => c.channel), ['link.status', 'link.newCode']);
      assert.equal(ui.nodes.link.dataset.state, 'waiting');
      assert.equal(ui.nodes['link-qr-code'].hidden, false);
      assert.notEqual(h.flow.status().qr, first.qr, 'the click actually generates a fresh code');
      assert.equal(h.channels.length, 2); assert.equal(h.channels[0].closed, true);
      h.channels[1].deliver(phoneEnvelope(h.flow.status(), { code: 'C'.repeat(43) }).frame);
      assert.equal((await h.flow.settled()).state, 'ready-for-initial-sync', 'the fresh link can commit once storage recovers');
      assert.equal(attempts, 2); assert.equal(h.flow.context().state, 'ready-for-initial-sync');
    } finally { h?.flow.stop(); await s.cleanup(); }
  });
});
// The reference (design/exports/DesktopLink.dc.html) pads the OUTER container (48px 24px) and caps the INNER layout at
// 980px, so the content may be 980px wide. This computes, from the authored link.css + shell.css declarations under
// border-box arithmetic, the widest the .link-layout content can be. Deterministic stylesheet arithmetic, not a render.
async function linkStyles() {
  const css = ((await readFile(new URL('../src/renderer/tokens.css', import.meta.url), 'utf8'))
    + (await readFile(new URL('../src/renderer/shell.css', import.meta.url), 'utf8'))
    + (await readFile(new URL('../src/renderer/link.css', import.meta.url), 'utf8'))).replace(/\/\*[\s\S]*?\*\//g, '');
  const vars = Object.fromEntries([...css.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
  const decls = (selector) => {
    const out = {};
    for (const m of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
      if (!m[1].split(',').map((s) => s.trim()).includes(selector)) continue;
      for (const d of m[2].split(';')) { const i = d.indexOf(':'); if (i > 0) out[d.slice(0, i).trim()] = d.slice(i + 1).trim(); }
    }
    return out;
  };
  const resolve = (value) => value?.replace(/var\((--[a-z0-9-]+)\)/g, (_m, name) => resolve(vars[name]));
  const px = (value) => {
    const m = /^(\d+(?:\.\d+)?)px$/.exec(value ?? '');
    assert.ok(m, `a px length: ${value}`); return Number(m[1]);
  };
  const length = (value) => {
    const resolved = resolve(value), calc = /^calc\(([\d.]+px) - 2 \* ([\d.]+px)\)$/.exec(resolved ?? '');
    return calc ? px(calc[1]) - 2 * px(calc[2]) : px(resolved);
  };
  const inline = (padding) => { const parts = padding.split(/\s+/); return px(parts[1] ?? parts[0]) * 2; };
  const cap = (rules) => {
    const max = resolve(rules['max-width']);
    if (max === undefined || max === 'none') return Infinity;
    return length(max) - (rules['box-sizing'] === 'border-box' && rules.padding ? inline(resolve(rules.padding)) : 0);
  };
  return { decls, resolve, inline, cap };
}
test('AC1: the link layout content can be as wide as the reference (980px), not narrowed by the page padding', async () => {
  const { decls, resolve, cap } = await linkStyles();
  const page = { ...decls('main'), ...decls('main.link-page') }, layout = decls('.link-layout');
  assert.equal(page.padding, 'var(--link-page-padding)');
  assert.equal(resolve(page.padding), '48px 24px', 'the reference page padding (outer container)');
  assert.equal(resolve('var(--link-layout-max)'), '980px', 'the reference content width (inner layout)');
  assert.equal(Math.min(cap(page), cap(layout)), 980, 'the widest the link layout content can be');
  assert.equal(layout['max-width'], 'var(--link-layout-max)', 'the inner layout owns the content cap');
  assert.equal(layout['margin-inline'], 'auto', 'the inner layout stays centered in the padded page');
});
test('AC2: sibling sections retain their previous widths and centering when only the link layout widens', async () => {
  const { decls, resolve, inline, cap } = await linkStyles();
  const page = { ...decls('main'), ...decls('main.link-page') };
  const pagePadding = inline(resolve(page.padding));
  for (const selector of ['.diagnostics', '.devices', '#update', '.idle-banner', '.idle-footer']) {
    const rules = { ...decls(selector), ...decls('main.link-page > :not(.link-layout)') };
    const padding = rules.padding ? inline(resolve(rules.padding)) : 0;
    for (const viewport of [1440, 1024, 980, 800, 480]) {
      const pageContent = Math.min(viewport - pagePadding, cap(page));
      const content = Math.min(pageContent - padding, cap(rules));
      const previousOuter = Math.min(viewport, 980) - pagePadding;
      assert.equal(content, previousOuter - padding, `${selector}: content width at ${viewport}px`);
      assert.equal(rules['margin-inline'], 'auto', `${selector}: stays centered`);
      assert.equal((viewport - content - padding) / 2, (viewport - previousOuter) / 2, `${selector}: previous left edge`);
    }
  }
});

// An independent reader for the version-6 / level-M QR the link URI needs, written from ISO/IEC 18004 tables (not from
// src/main/qr.ts): function-module layout, format bits, unmasking, zigzag order, block de-interleave, a Reed-Solomon
// syndrome check over GF(256)/0x11D, and byte-mode parsing.
function readQrV6(rows) {
  const size = rows.length, m = rows.map((r) => [...r].map((c) => c === '1'));
  assert.equal(size, 41, 'version 6');
  const isFunction = (x, y) => (x <= 8 && y <= 8) || (x >= size - 8 && y <= 8) || (x <= 8 && y >= size - 8) || x === 6 || y === 6
    || (x >= 32 && x <= 36 && y >= 32 && y <= 36);
  let format = 0;
  for (let i = 0; i < 8; i++) format |= (m[8][size - 1 - i] ? 1 : 0) << i;
  for (let i = 8; i < 15; i++) format |= (m[size - 15 + i][8] ? 1 : 0) << i;
  const data = (format ^ 0x5412) >>> 10, ecl = data >>> 3, mask = data & 7;
  const maskFn = [(x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
    (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0][mask];
  const bits = [];
  let up = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right = 5; // the vertical timing column is skipped
    for (let i = 0; i < size; i++) {
      const y = up ? size - 1 - i : i;
      for (const x of [right, right - 1]) if (!isFunction(x, y)) bits.push(m[y][x] !== maskFn(x, y));
    }
    up = !up;
  }
  const codewords = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) codewords.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | (b ? 1 : 0), 0));
  const exp = [], log = []; for (let i = 0, x = 1; i < 255; i++) { exp[i] = x; log[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
  const mul = (a, b) => (a === 0 || b === 0 ? 0 : exp[(log[a] + log[b]) % 255]);
  const blocks = [0, 1, 2, 3].map((b) => [...Array.from({ length: 27 }, (_, j) => codewords[j * 4 + b]),
    ...Array.from({ length: 16 }, (_, j) => codewords[108 + j * 4 + b])]);
  const syndromes = blocks.map((block) => Array.from({ length: 16 }, (_, i) => block.reduce((acc, c) => mul(acc, exp[i]) ^ c, 0)));
  const payload = blocks.flatMap((block) => block.slice(0, 27));
  const stream = payload.flatMap((byte) => Array.from({ length: 8 }, (_, i) => (byte >>> (7 - i)) & 1));
  const take = (n) => stream.splice(0, n).reduce((a, b) => (a << 1) | b, 0);
  const mode = take(4), count = take(8);
  const text = Buffer.from(Array.from({ length: count }, () => take(8))).toString('utf8');
  return { ecl, mode, text, rawBits: bits.length, syndromes };
}
test('AC1: the painted QR decodes, independently, to exactly the link URI (byte mode, level M, valid Reed-Solomon)', async () => {
  const s = await freshStore();
  try {
    const h = linkHarness({ store: s.store });
    for (let i = 0; i < 3; i++) {
      const shown = await h.flow.newCode();
      const read = readQrV6(shown.qr.split('/'));
      assert.equal(read.rawBits, 1383, 'the spec\'s data-module count for version 6');
      assert.equal(read.ecl, 0, 'level M'); assert.equal(read.mode, 0b0100, 'byte mode');
      assert.deepEqual(read.syndromes.flat().filter((v) => v !== 0), [], 'every block is a valid Reed-Solomon codeword');
      assert.equal(read.text, shown.uri);
    }
  } finally { await s.cleanup(); }
});
