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
  // checkbox, which cannot carry typed text, plus (MSGR-13.2-DESKTOP) the workspace's New message picker filter, which is
  // outside the link screen, shown only once linked, and filters already-synced contact names locally, and (MSGR-13.3-DESKTOP)
  // the two on-device search fields, also workspace-only, answered in the main process over the encrypted store, and
  // (MSGR-13.4-DESKTOP) the two Settings > Chat folders name fields, in a section hidden until linked (folders.js).
  const linkScreen = html.slice(html.indexOf('<div class="link-layout">'), html.indexOf('<section class="diagnostics"'));
  assert.match(linkScreen, /id="link-new-code"/, 'the sliced region is the link screen');
  assert.doesNotMatch(linkScreen, /<input\b|<textarea\b|<select\b|contenteditable|<form\b/i);
  assert.deepEqual([...html.matchAll(/<input\b[^>]*>/gi)].map((m) => m[0].match(/id="([^"]+)"/)[1]),
    // MSGR-15.3-DESKTOP: New group's name / filter and a group's edit fields, workspace-only (shown once linked).
    // MSGR-18.6-DESKTOP: the contact profile's nickname field, workspace-only (in the details, shown once linked).
    // MSGR-15.6-DESKTOP: Add members' name filter ('group-add-filter', below, in the page-level dialog hidden in the markup) filters already-offered names locally.
    ['picker-filter', 'group-create-name', 'group-create-filter', 'search-field', 'chat-search-field', 'nickname-field', 'group-edit-name', 'group-edit-about',
      // MSGR-15.5-DESKTOP: the admin-only invite link's readonly, selectable display field (no typed text), inside the details panel.
      'group-invite-link',
      // MSGR-23.7-DESKTOP: the story viewer's Reply field, inside the workspace's #story-viewer (shown once linked); it leaves only through stories.reply.
      'story-reply', 'onboarding-name',
      // MSGR-15.1-DESKTOP: onboarding step 2's profile fields, inside the hidden #onboarding section (asserted below).
      'ob-profile-first', 'ob-profile-last', 'ob-profile-about', 'diagnostics-opt-in',
      // MSGR-20.6-DESKTOP: Settings > Sounds' Message sounds checkbox, outside the link screen; it cannot carry typed text.
      'sounds-toggle', 'folders-rename-name', 'folders-new-name',
      // MSGR-16.4-DESKTOP: Settings > Username's field, in a section hidden unless a linked account has a username.
      'username-input',
      // MSGR-15.1-DESKTOP: Settings > Profile's fields, in a settings-only section hidden in the markup.
      'profile-edit-first', 'profile-edit-last', 'profile-edit-about',
      // MSGR-15.5-DESKTOP: Join with link's field, inside the page-level #group-join-dialog hidden in the markup; it leaves only through groups.join.
      'group-join-link', 'group-add-filter',
      // MSGR-23.21-DESKTOP: New story's caption field (Photo / Video, at most 200 characters), inside the same hidden dialog; it leaves only through stories.postMedia.
      // The legacy file input (story-media-file) is gone: the renderer holds no file picker and no file bytes.
      'story-media-caption',
      // MSGR-23.20-DESKTOP: New story's link field, inside the #story-compose dialog hidden in the markup (asserted below).
      'story-link-input',
      // MSGR-23.22-DESKTOP: New custom list's name field, inside the same hidden dialog; it holds a list's own name and leaves only through stories.createList.
      'story-list-name']);
  assert.match(html, /<div id="group-join-dialog" class="folder-confirm" role="dialog" aria-modal="true" aria-labelledby="group-join-title" hidden>/, 'the join dialog is hidden in the markup');
  assert.match(html, /<input id="group-invite-link" class="group-field" type="text" readonly /, 'the invite link field is read-only');
  assert.doesNotMatch(html, /type="file"/i, 'MSGR-23.21: no file input anywhere: the OS dialog opens in the main process');
  assert.match(html, /<input id="story-media-caption" class="story-media-caption" type="text" maxlength="200" [^>]* hidden>/, 'the caption field is hidden until media is picked');
  assert.match(html, /<section id="story-compose" class="story-compose"[^>]* hidden>/, 'the New story dialog is hidden in the markup');
  assert.match(html, /<section id="profile" class="devices settings-section profile-edit"[^>]* hidden>/, 'the profile section is hidden in the markup');
  assert.match(html, /<section id="username" class="devices username"[^>]* hidden>/, 'the username section is hidden in the markup');
  // MSGR-12.13-DESKTOP: the onboarding username field, in a section hidden until a LINKED account without a username is routed to it.
  assert.match(html, /<section id="onboarding" class="onboarding" aria-label="Set up your account" hidden>/);
  assert.match(html, /<section id="folders" class="devices" aria-labelledby="folders-title" hidden>/, 'the folder fields start hidden (shown once linked)');
  for (const id of ['picker-filter', 'search-field', 'chat-search-field']) {
    assert.ok(html.indexOf(`id="${id}"`) < html.indexOf('<main class="link-page">'), `${id} is in the workspace, not the link page`);
  }
  // MSGR-14.1-DESKTOP: the conversation composer, also workspace-only (a chat must be open); MSGR-23.20-DESKTOP: New story's text,
  // inside its hidden dialog, which only a trusted click in the Stories view opens.
  assert.deepEqual([...html.matchAll(/<textarea\b[^>]*>/gi)].map((m) => m[0].match(/id="([^"]+)"/)[1]), ['composer-field', 'story-text']);
  assert.ok(html.indexOf('id="composer-field"') < html.indexOf('<main class="link-page">'), 'the composer is in the workspace, not the link page');
  assert.doesNotMatch(html, /contenteditable|<form\b/i);
  // MSGR-14.13-DESKTOP: the one select is the voice recorder's microphone chooser, workspace-only (an open direct chat),
  // listing only main-process microphone labels; a select cannot carry typed text.
  // MSGR-15.14-DESKTOP: and Settings > Calls' three device pickers (microphone, speaker, camera), each hidden until the user asks.
  assert.deepEqual([...html.matchAll(/<select\b[^>]*>/gi)].map((m) => m[0].match(/id="([^"]+)"/)[1]),
    ['voice-record-device', 'calls-microphone-device', 'calls-speaker-device', 'calls-camera-device']);
  assert.ok(html.indexOf('id="voice-record-device"') < html.indexOf('<main class="link-page">'), 'the microphone chooser is in the workspace, not the link page');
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
// MSGR-11.59-DESKTOP N3 / N4: red before the fix; the run is retained in test/fixtures/provisioning/retained/
// msgr-11-59-prefix-red.log (fixtures/provisioning/prefix-red-msgr-11-59.mjs <base>).
test('MSGR-11.59 N3: secure storage failing hides Show a new code (a no-op there); any other failure keeps it usable', async () => {
  const store = await loadLinkUi([{ state: 'failed', reason: 'store-unavailable', qr: '' }]);
  await store.rendered(1); await drain();
  assert.equal(store.nodes['link-status'].textContent, 'Secure storage on this computer is unavailable.');
  assert.equal(store.nodes['link-new-code'].hidden, true, 'no inert button');
  assert.equal(store.nodes.link.dataset.state, 'failed'); assert.equal(store.nodes.link.dataset.reason, 'store-unavailable');
  for (const reason of ['expired', 'network', 'replayed', 'store']) {
    const other = await loadLinkUi([{ state: 'failed', reason, qr: '' }]);
    await other.rendered(1); await drain();
    assert.equal(other.nodes['link-new-code'].hidden, false, reason); assert.equal(other.nodes['link-new-code'].disabled, false, reason);
  }
});
// Review round 1: only the STATIC store failure (main.ts staticLinkFlow, the store refused to open) is inert; the live
// flow's failed record commit also reports the store, but its newCode issues a fresh code, so the button stays usable.
test('MSGR-11.59 N3: a live flow whose record commit failed keeps Show a new code, and it issues a fresh code', async () => {
  const s = await freshStore();
  try {
    const failing = { get: (namespace, id) => s.store.get(namespace, id), put: async () => { throw new Error('disk full'); } };
    const h = linkHarness({ store: failing });
    await h.flow.newCode();
    h.channels[0].deliver(phoneEnvelope(h.flow.status()).frame);
    const failed = await h.flow.settled();
    assert.deepEqual({ state: failed.state, reason: failed.reason }, { state: 'failed', reason: 'store' });
    const handlers = linkBoundary(() => h.flow);
    const ui = await loadLinkUi([], { onInvoke: (channel) => call(handlers, channel) });
    await ui.rendered(1); await drain();
    assert.equal(ui.nodes['link-status'].textContent, 'Secure storage on this computer is unavailable.');
    assert.equal(ui.nodes['link-new-code'].hidden, false, 'the live flow can still show a new code');
    assert.equal(ui.nodes['link-new-code'].disabled, false);
    ui.click('link-new-code'); await ui.rendered(2);
    assert.equal(ui.nodes.link.dataset.state, 'waiting', 'a fresh code, not a relaunch');
    h.flow.stop();
  } finally { await s.cleanup(); }
  const inert = await loadLinkUi([], { onInvoke: (channel) => call(linkBoundary(() => staticLinkFlow('failed', 'store-unavailable')), channel) });
  await inert.rendered(1); await drain();
  assert.equal(inert.nodes['link-status'].textContent, 'Secure storage on this computer is unavailable.');
  assert.equal(inert.nodes['link-new-code'].hidden, true, 'the store that refused to open has no new code to show');
});
test('MSGR-11.59 N4: the link page pads OUTSIDE the 980 px content, as DesktopLink.dc.html (shipped CSS; measured by the layout probe)', async () => {
  const css = await readFile(new URL('../src/renderer/link.css', import.meta.url), 'utf8');
  const rule = css.match(/\nmain\.link-page \{([^}]*)\}/)[1];
  assert.match(rule, /box-sizing: border-box/);
  assert.match(rule, /max-width: calc\(var\(--link-layout-max\) \+ 2 \* var\(--link-page-padding-inline\)\)/, 'the cap adds both inline paddings back');
  assert.match(css, /--link-page-padding: 48px var\(--link-page-padding-inline\);/); assert.match(css, /--link-page-padding-inline: 24px;/);
  assert.match(css, /--link-layout-max: 980px;/);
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
