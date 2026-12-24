// MSGR-30.3-DESKTOP: the verified badge's main-process half and its design / source pins. A contact is VERIFIED here exactly when
// safety-numbers.ts says so (verifiedPeers() shares status()'s rule), chats-boundary.ts hands that to the renderer as the REQUIRED
// boolean `verified` of chats.list and chats.contact (a direct row only), and chats.status's revision digests it, so one change
// moves it once. State is written only by production paths (fixtures/messages/harness.mjs `safety: true`: the real encrypted
// store, libsignal peers, account sync, chat list and safety numbers through the production dispatcher); a phone's verifySync is
// the own-device receive path. The renderer half is test/verified-badge-ui.test.mjs; the measured one is test/layout/verified-badge.mjs.
// Pre-fix red run: test/fixtures/verified-badge/prefix-red.mjs (retained/msgr-30-3-prefix-red.log).
process.env.TZ = 'UTC';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { IdentityKeyPair } from '@signalapp/libsignal-client';
import { chatsBoundary } from '../dist/main/chats-boundary.js';
import { accountNamespace, accountStateRecordId } from '../dist/main/account-sync-reducers.js';
import { changeRecordId, createSafetyNumbers } from '../dist/main/safety-numbers.js';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { alice, bob, entrypoint, messagesFixture } from './fixtures/messages/harness.mjs';
import { peerDevice } from './fixtures/messages/peers.mjs';
import { createDom } from './fixtures/settings/dom.mjs';
import { badgeColours, contexts } from './fixtures/verified-badge/css.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const ALICE = 'Alice Liddell';
const b64 = (bytes) => Buffer.from(bytes).toString('base64');
const pinnedOf = (f, aci) => f.h.store().get('inbox', `peer-identity/${aci}`)?.value ?? null;
const anotherKey = () => b64(IdentityKeyPair.generate().publicKey.serialize());

/** Linked; Alice pinned by a first send both her devices read (as safety-hold.test.mjs does). */
async function pinnedAlice() {
  const f = await messagesFixture({ safety: true });
  const ref = await f.ref(ALICE);
  await f.call('messages.send', { ref, text: 'quartz-badge-first', quoteRef: '' });
  await f.settled('first send');
  for (const n of [1, 2]) await f.reads(f.device(alice, n));
  return { f, ref };
}
/** Every chats.list row of the latest status (the production handlers, as the renderer reads them). */
async function rowsOf(f, call = (channel, payload) => f.call(channel, payload)) {
  const s = await call('chats.status', {}), rows = [];
  for (let index = 0; index < s.rows; index++) rows.push(await call('chats.list', { index }));
  return rows;
}
const contactsOf = async (f, call = (channel, payload) => f.call(channel, payload)) => {
  const s = await call('chats.status', {}), out = [];
  for (let index = 0; index < s.contacts; index++) out.push(await call('chats.contact', { index }));
  return out;
};
const rowFor = (rows, title) => rows.find((r) => r.title === title);
const safetyPorts = (f, extra = {}) => ({ ready: () => { const ctx = f.h.context(), store = f.h.store(); return ctx.state === 'ready-for-initial-sync' && store ? { ctx, store } : null; },
  peers: () => f.peerLayer(), fetchBundle: async () => null, members: () => f.h.chats.members(), emit: async () => 'refused', exclusive: (work) => work(), release: async () => {},
  now: () => f.h.clock.now, ...extra });
const reregister = (f) => {
  const identity = Buffer.from(IdentityKeyPair.generate().serialize());
  f.accounts.set(alice, [1, 2].map((n) => peerDevice({ aci: alice, deviceId: n, identity, registrationId: 8000 + n })));
};

test('MSGR-30.3 registry: chats.list and chats.contact gain exactly the REQUIRED boolean verified, and no aci, key or number field', () => {
  assert.equal(capabilities['chats.list'].response.verified, 'boolean');
  assert.equal(capabilities['chats.contact'].response.verified, 'boolean');
  // MSGR-33.8-DESKTOP appends the REQUIRED boolean allowsShots after verified on both.
  assert.deepEqual(Object.keys(capabilities['chats.contact'].response), ['schemaVersion', 'found', 'ref', 'name', 'verified', 'allowsShots']);
  assert.deepEqual(Object.keys(capabilities['chats.list'].response).slice(-6), ['composing', 'composingPhrase', 'verified', 'allowsShots', 'locked', 'notify']); // MSGR-16.7-DESKTOP appends the REQUIRED closed word notify
  assert.deepEqual(Object.keys(capabilities['chats.status'].response), ['schemaVersion', 'linked', 'rows', 'requests', 'contacts', 'revision'], 'chats.status is unchanged');
  for (const channel of ['chats.list', 'chats.contact']) for (const field of Object.keys(capabilities[channel].response)) assert.doesNotMatch(field, /aci|hash|number|phone|uuid|guid|key/i, `${channel}.${field}`);
});

test('MSGR-30.3 AC1 / AC2: verifiedPeers() is the ONE rule status() answers by, through a verify here, a superseding verify from another own device, the phone\'s verify, a safety number change and its Accept', async () => {
  const { f, ref } = await pinnedAlice();
  try {
    const state = async () => (await f.call('safety.status', { ref })).state;
    const badge = async () => rowFor(await rowsOf(f), ALICE).verified;
    const picker = async () => (await contactsOf(f)).find((c) => c.name === ALICE).verified;
    const peers = () => [...f.safety.verifiedPeers([alice, bob, f.h.ctx.aci])];
    const snapshot = async () => [await state(), await badge(), await picker(), peers()];
    assert.deepEqual(await snapshot(), ['unverified', false, false, []], 'pinned but never marked: no badge');
    // This device's trusted Mark as verified (the digits shown now).
    const shown = await f.call('safety.status', { ref });
    assert.equal((await f.call('safety.verify', { ref, digits: shown.digits })).done, true); await f.settled('verified here');
    assert.deepEqual(await snapshot(), ['verified', true, true, [alice]], 'verified here: the row and the picker contact wear it');
    // Another own device supersedes verify:<aci> with another valid key: no longer the pinned key, so no longer verified.
    f.h.clock.now += 1000;
    await f.h.phoneSends([{ v: 1, kind: 'verifySync', timestamp: f.h.clock.now, peerAci: alice, identityKey: anotherKey() }]); await f.settled('superseded');
    assert.deepEqual(await snapshot(), ['unverified', false, false, []], 'a newer verify naming another key takes the badge away');
    // The phone verifies the pinned key again.
    f.h.clock.now += 1000;
    await f.h.phoneSends([{ v: 1, kind: 'verifySync', timestamp: f.h.clock.now, peerAci: alice, identityKey: pinnedOf(f, alice) }]); await f.settled('phone verified');
    assert.deepEqual(await snapshot(), ['verified', true, true, [alice]], 'the phone\'s verify brings it back');
    // Alice re-registers under a fresh identity and the next send discovers it: the change is recorded, the badge goes.
    reregister(f);
    await f.call('messages.send', { ref, text: 'quartz-badge-discovers', quoteRef: '' }); await f.settled('change discovered');
    assert.deepEqual(await snapshot(), ['changed', false, false, []], 'a safety number change removes it');
    // Accept is not Verify: the new number is trusted for sending, the badge stays off until Mark as verified.
    const changed = await f.call('safety.status', { ref });
    assert.equal((await f.call('safety.accept', { ref, digits: changed.digits })).done, true); await f.settled('accepted');
    assert.deepEqual(await snapshot(), ['unverified', false, false, []], 'Accept alone shows no badge');
  } finally { await f.cleanup(); }
});

test('MSGR-30.3 AC4: a group row and Note to Self are never verified, even when the reader names EVERY aci (including this account\'s own)', async () => {
  const { f } = await pinnedAlice();
  try {
    const asked = [];
    const everyone = { verifiedPeers: (acis) => { asked.push([...acis]); return new Set([...acis, f.h.ctx.aci, alice, bob]); } };
    const handlers = chatsBoundary(() => f.h.chats, () => f.h.clock.now, () => 0, () => null, () => everyone);
    const call = (channel, payload = {}) => dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel, payload });
    const rows = await rowsOf(f, call);
    assert.equal(asked.length, 1, 'ONE read per chats.status for the rows and the picker together');
    assert.deepEqual(rows.map((r) => [r.kind, r.verified]).sort(), [['direct', true], ['group', false], ['noteToSelf', false]],
      'the direct row is named verified by the stub, the group (whose members the stub also names) and Note to Self never are');
    assert.deepEqual((await contactsOf(f, call)).map((c) => c.verified), [true, true], 'positive control: the stub does name both picker contacts');
    assert.equal(rowFor(rows, 'Book club').verified, false);
    assert.equal(rowFor(rows, 'Note to Self').verified, false);
    assert.ok(asked.every((list) => !list.includes(f.h.ctx.aci)), 'this account\'s own aci is never even asked about');
    // A reader that throws, answers nothing or answers a shape that is not a set, or is absent, verifies nobody (fail closed).
    for (const reader of [{ verifiedPeers: () => { throw new Error('reader down'); } }, { verifiedPeers: () => undefined }, { verifiedPeers: (acis) => acis }, null]) {
      const quiet = chatsBoundary(() => f.h.chats, () => f.h.clock.now, () => 0, () => null, () => reader);
      const ask = (channel, payload = {}) => dispatchCapability(quiet, { senderUrl: entrypoint, entrypoint, channel, payload });
      assert.deepEqual((await rowsOf(f, ask)).map((r) => r.verified), [false, false, false], 'Alice, the group and Note to Self');
    }
  } finally { await f.cleanup(); }
});

test('MSGR-30.3 AC2: chats.status\'s revision moves exactly once per verification change and not on an idle poll; a poll builds the chat list once and asks members() never', async () => {
  const { f, ref } = await pinnedAlice();
  try {
    const memberCalls = { safety: 0 }, counts = { overview: 0, members: 0 }, base = f.h.chats;
    const mine = createSafetyNumbers(safetyPorts(f, { members: () => { memberCalls.safety++; return f.h.chats.members(); } }));
    const counted = Object.freeze({ ...base, overview: () => { counts.overview++; return base.overview(); }, members: () => { counts.members++; return base.members(); } });
    const handlers = chatsBoundary(() => counted, () => f.h.clock.now, () => 0, () => null, () => mine);
    const status = async () => (await dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel: 'chats.status', payload: {} })).revision;
    const r0 = await status();
    assert.equal(await status(), r0, 'an idle poll moves nothing');
    assert.deepEqual([counts, memberCalls], [{ overview: 2, members: 0 }, { safety: 0 }], 'one overview() per poll, no members() read by the chat list or the badge');
    const shown = await f.call('safety.status', { ref });
    await f.call('safety.verify', { ref, digits: shown.digits }); await f.settled('verified');
    const r1 = await status();
    assert.notEqual(r1, r0, 'a verification change moves the revision');
    assert.equal(await status(), r1, 'and only once');
    f.h.clock.now += 1000;
    await f.h.phoneSends([{ v: 1, kind: 'verifySync', timestamp: f.h.clock.now, peerAci: alice, identityKey: anotherKey() }]); await f.settled('superseded');
    const r2 = await status();
    assert.notEqual(r2, r1); assert.equal(await status(), r2);
    assert.equal(memberCalls.safety, 0, 'verifiedPeers() never builds the chat list');
  } finally { await f.cleanup(); }
});

test('MSGR-30.3 failure boundaries: an unready store, no peer layer or an unreadable account state verify nobody; one peer\'s off-schema change record unverifies only that peer', async () => {
  const f = await messagesFixture({ safety: true });
  try {
    const aliceRef = await f.ref(ALICE);
    await f.call('messages.send', { ref: aliceRef, text: 'quartz-badge-alice', quoteRef: '' });
    await f.settled('Alice pinned');
    await f.call('messages.send', { ref: await f.ref('Book club'), text: 'quartz-badge-group', quoteRef: '' });
    await f.settled('Bob pinned by the group hand-off');
    for (const n of [1, 2]) await f.reads(f.device(alice, n));
    assert.ok(pinnedOf(f, alice) && pinnedOf(f, bob), 'both peers pinned');
    f.h.clock.now += 1000;
    await f.h.phoneSends([{ v: 1, kind: 'verifySync', timestamp: f.h.clock.now, peerAci: alice, identityKey: pinnedOf(f, alice) },
      { v: 1, kind: 'verifySync', timestamp: f.h.clock.now, peerAci: bob, identityKey: pinnedOf(f, bob) }]);
    await f.settled('both verified');
    assert.deepEqual([...f.safety.verifiedPeers([alice, bob])].sort(), [alice, bob].sort(), 'positive control: both verified');
    // One peer's change record is off-schema: that peer fails closed, the other keeps its badge.
    await f.h.store().put('inbox', changeRecordId(bob), { format: 'not-a-change-record' });
    assert.deepEqual([...f.safety.verifiedPeers([alice, bob])], [alice], 'only the peer with the unreadable record loses it');
    // Alice has a direct chat row; Bob is a picker contact only (no direct conversation): each shows what its own record says.
    assert.equal(rowFor(await rowsOf(f), ALICE).verified, true);
    assert.deepEqual((await contactsOf(f)).map((c) => [c.name, c.verified]).sort(), [['', false], [ALICE, true]]);
    // Shapes the rule skips: not a lowercase uuid, this account's own aci, a peer nobody verified.
    assert.deepEqual([...f.safety.verifiedPeers(['', 'not-a-uuid', 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA', f.h.ctx.aci, 'ffffffff-ffff-4fff-8fff-ffffffffffff'])], []);
    // Ports that cannot answer.
    const unmet = [];
    const unready = createSafetyNumbers(safetyPorts(f, { ready: () => null, members: () => { unmet.push('members'); return []; } }));
    const noPeers = createSafetyNumbers(safetyPorts(f, { peers: () => null, members: () => { unmet.push('members'); return []; } }));
    assert.deepEqual([[...unready.verifiedPeers([alice])], [...noPeers.verifiedPeers([alice])], unmet], [[], [], []], 'nothing verified, and members() is never consulted');
    // An unreadable account state: nobody is verified (status() would throw; the list must not).
    const unreadable = createSafetyNumbers(safetyPorts(f, { ready: () => { const r = safetyPorts(f).ready(); return r && { ctx: r.ctx, store: { get: () => { throw new Error('account state unreadable'); } } }; } }));
    assert.deepEqual([...unreadable.verifiedPeers([alice, bob])], []);
  } finally { await f.cleanup(); }
});

test('MSGR-30.3 wiring: main.ts hands chatsBoundary the safety numbers (a dormant port would leave every badge off), and the harness mirrors it', async () => {
  const main = await read('src/main/main.ts'), harness = await read('test/fixtures/messages/harness.mjs');
  assert.match(main, /chatsBoundary\(\(\) => chats, Date\.now, \(\) => profiles\.revision\(\), \(\) => typing, \(\) => safety, \(\) => profiles, \(\) => screenshots\.lockedMember, \(\) => screenshots\.redactedMember, \(\) => chatMute\.notify\)/);
  assert.match(harness, /chatsBoundary\(\(\) => h\.chats, \(\) => h\.clock\.now, \(\) => 0, \(\) => typing, \(\) => safety, \(\) => null, \(\) => screenshots\?\.lockedMember \?\? null, \(\) => screenshots\?\.redactedMember \?\? null, \(\) => chatMute\?\.notify \?\? null\)/);
  assert.match(await read('src/renderer/index.html'), /<script src="\.\/verified-badge\.js" defer><\/script>/);
  assert.match(await read('src/renderer/index.html'), /<link rel="stylesheet" href="\.\/verified-badge\.css">/);
});

test('MSGR-30.3 contract record: no new capability, exactly the two widened responses', async () => {
  const record = await read('contracts/msgr-30-3-desktop.yaml');
  assert.match(record, /^key: MSGR-30\.3-DESKTOP$/m);
  assert.match(record, /^ {2}capabilities: \[\]$/m);
  const widened = [...record.matchAll(/^ {4}- (chats\.[a-z.]+)$/gm)].map((m) => m[1]);
  assert.deepEqual(widened, ['chats.list.verified', 'chats.contact.verified']);
  // The record is only true if the registry says so: each widened field is a REQUIRED boolean of that response.
  for (const name of widened) assert.equal(capabilities[name.slice(0, name.lastIndexOf('.'))].response[name.slice(name.lastIndexOf('.') + 1)], 'boolean', name);
  assert.match(record, /^ {2}registrationApi: false$/m); assert.match(record, /^ {2}recoveryKeyApi: false$/m);
  assert.match(record, /nothing: the badge is derived on every chats\.status poll/);
});

// ---- The design of record: design/exports/DesktopContactInfo.dc.html lines 32, 46 and 58. ----
const artboard = await read('design/exports/DesktopContactInfo.dc.html');
const svgs = [...artboard.matchAll(/<svg width="(\d+)" height="(\d+)" viewBox="0 0 24 24" role="img" aria-label="Verified" style="([^"]*)">(.*?)<\/svg>/g)];
const sealOf = (inner) => /<path d="([^"]+)" fill="url\(#vfade\)" stroke="var\(--bg\)" stroke-width="([\d.]+)" paint-order="stroke"\/>/.exec(inner);
const checkOf = (inner) => /<path d="([^"]+)" fill="none" stroke="var\(--on-accent\)" stroke-width="([\d.]+)" stroke-linecap="(\w+)" stroke-linejoin="(\w+)"\/>/.exec(inner);

async function loadBadge() {
  const dom = createDom();
  dom.document.createElementNS = (_ns, tag) => dom.element(tag);
  const context = vm.createContext({ window: {}, document: dom.document });
  vm.runInContext(await read('src/renderer/verified-badge.js'), context, { filename: 'verified-badge.js' });
  return { dom, window: context.window };
}

test('MSGR-30.3 AC1 artboard: the component draws the artboard\'s seal, check, ring and gradient byte for byte, and the stylesheet\'s sizes are its numbers', async () => {
  assert.equal(svgs.length, 2, 'the artboard draws the badge twice: on a list avatar and beside the header name');
  const [list, header] = svgs.map((m) => ({ size: Number(m[1]), style: m[3], seal: sealOf(m[4]), check: checkOf(m[4]) }));
  assert.deepEqual([list.size, header.size], [16, 18]);
  assert.equal(list.style, 'position: absolute; right: -5px; bottom: -5px; overflow: visible');
  assert.equal(list.seal[1], header.seal[1], 'both draw the same seal');
  assert.deepEqual([list.seal[2], list.check[2], list.check[3], list.check[4]], ['3', '2.4', 'round', 'round']);
  assert.deepEqual([list.check[1], header.check[1]], ['M7.6 12.3l3 3 5.8-6.2', 'M7.6 12.3l3 3 5.8-6.2']);
  assert.match(artboard, /<linearGradient id="vfade" x1="0" y1="0" x2="1" y2="1"><stop offset="0" style="stop-color: var\(--accent-1\)"\/><stop offset="1" style="stop-color: var\(--accent-2\)"\/><\/linearGradient>/);
  assert.match(artboard, /align-items: center; gap: 6px; font-weight: 600; font-size: 17px">\{\{display\}\}<sc-if value="\{\{verified\}\}"/, 'the header name gap');
  // The component.
  const { window } = await loadBadge();
  const badge = window.msgrVerifiedBadge.create(), [seal, check] = badge.children;
  assert.deepEqual([badge.localName, badge.getAttribute('viewBox'), badge.getAttribute('aria-hidden'), badge.getAttribute('data-verified-badge'), badge.getAttribute('class')],
    ['svg', '0 0 24 24', 'true', '', 'verified-badge']);
  assert.deepEqual([seal.getAttribute('class'), seal.getAttribute('d')], ['verified-seal', list.seal[1]], 'the artboard\'s seal path');
  assert.deepEqual([check.getAttribute('class'), check.getAttribute('d')], ['verified-check', list.check[1]], 'the artboard\'s check path');
  assert.equal(badge.getAttribute('style'), null, 'no inline style (CSP style-src self)');
  // The stylesheet's named sizes are the artboard's.
  const css = await read('src/renderer/verified-badge.css');
  for (const [name, value] of [['--vb-avatar-size', '16px'], ['--vb-avatar-offset', '5px'], ['--vb-name-gap', '6px'], ['--vb-ring', '3px'], ['--vb-check', '2.4px'], ['--vb-name-size', '1lh']]) {
    assert.match(css, new RegExp(`${name}: ${value.replace('.', '\\.')};`), name);
  }
  assert.match(css, /\.verified-seal \{[^}]*paint-order: stroke;[^}]*\}/); assert.match(css, /\.verified-check \{[^}]*stroke-linecap: round; stroke-linejoin: round;[^}]*\}/);
  assert.match(css, /right: calc\(-1 \* var\(--vb-avatar-offset\)\); bottom: calc\(-1 \* var\(--vb-avatar-offset\)\);/);
  // A verified avatar stops clipping (workspace.css clips a profile picture) and its picture rounds itself; the badge paints above it.
  assert.match(css, /\.avatar\[data-verified="true"\] \{ position: relative; overflow: visible; \}/);
  assert.match(css, /\.avatar\[data-verified="true"\] > \.profile-pixels \{ border-radius: inherit; \}/);
  assert.match(css, /width: var\(--vb-avatar-size\); height: var\(--vb-avatar-size\); z-index: 1;/);
});

test('MSGR-30.3 AC1 artboard: the shared component builds the badge once with a gradient whose stops follow the artboard, and its one global is frozen', async () => {
  const dom = createDom();
  const made = [];
  dom.document.createElementNS = (_ns, tag) => { const node = dom.element(tag); made.push(node); return node; };
  const context = vm.createContext({ window: {}, document: dom.document });
  vm.runInContext(await read('src/renderer/verified-badge.js'), context, { filename: 'verified-badge.js' });
  const gradient = made.find((n) => n.localName === 'linearGradient'), stops = made.filter((n) => n.localName === 'stop');
  assert.deepEqual([gradient.getAttribute('id'), ...['x1', 'y1', 'x2', 'y2'].map((a) => gradient.getAttribute(a))], ['verified-fade', '0', '0', '1', '1'], 'the artboard\'s vfade');
  assert.deepEqual(stops.map((s) => [s.getAttribute('class'), s.getAttribute('offset')]), [['verified-fade-from', '0'], ['verified-fade-to', '1']]);
  assert.equal(dom.body.children.filter((n) => n.getAttribute('class') === 'verified-defs').length, 1, 'ONE defs host per document');
  const descriptor = Object.getOwnPropertyDescriptor(context.window, 'msgrVerifiedBadge');
  assert.deepEqual([descriptor.writable, descriptor.configurable, descriptor.enumerable, Object.isFrozen(descriptor.value), Object.keys(descriptor.value)], [false, false, false, true, ['create', 'mark']]);
  assert.equal(Object.keys(descriptor.value).includes('bridge'), false);
});

test('MSGR-30.3 AC1: the badge colours resolve per theme from tokens.css: the accent fade seal, a background ring, an on-accent check (System dark / light, Light, Dark)', async () => {
  const expected = { dark: { from: '#FFFFFF', to: '#CDD3CF', ring: '#0F1315', check: '#0F1315' }, light: { from: '#2E3539', to: '#0B0F11', ring: '#F7F8F4', check: '#FFFFFF' } };
  assert.equal(contexts.length, 4);
  for (const context of contexts) {
    const c = await badgeColours(context), e = expected[context.mode];
    assert.deepEqual([c.stopFrom, c.stopTo, c.sealStroke, c.checkStroke], [e.from, e.to, e.ring, e.check], context.name);
    assert.deepEqual([c.sealFill, c.sealWidth, c.sealOrder, c.checkFill, c.checkWidth, c.checkCap, c.checkJoin],
      ['url(#verified-fade)', '3px', 'stroke', 'none', '2.4px', 'round', 'round'], `${context.name}: the artboard's paint`);
    assert.deepEqual([c.avatarSize, c.avatarOffset, c.nameGap, c.nameSize], ['16px', '5px', '6px', '1lh']);
  }
});

async function walk(dir) {
  const entries = await readdir(new URL(`../${dir}`, import.meta.url), { withFileTypes: true });
  return (await Promise.all(entries.map((e) => (e.isDirectory() ? walk(`${dir}${e.name}/`) : [`${dir}${e.name}`])))).flat();
}

test('MSGR-30.3 AC3 source: the old checkmark appears nowhere under src/; both name hosts are empty in the markup and the one shared component is the only place the seal is drawn', async () => {
  const files = (await walk('src/')).filter((f) => /\.(?:ts|js|cjs|html|css)$/.test(f));
  const text = Object.fromEntries(await Promise.all(files.map(async (f) => [f, await read(f)])));
  const hits = (needle) => files.filter((f) => text[f].includes(needle));
  assert.deepEqual(hits('M8 12.5l2.5 2.5L16 9.5'), [], 'the old check path');
  const html = text['src/renderer/index.html'];
  const hosts = [...html.matchAll(/<span id="([a-z-]+-verified)" class="verified"[^>]*>([\s\S]*?)<\/span>/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(hosts, [['conversation-verified', ''], ['contact-profile-verified', '']], 'the header and the contact profile title hosts carry no circle or check of their own');
  assert.equal([...html.matchAll(/<span id="[a-z-]+-verified" class="verified" role="img" aria-label="Verified" hidden><\/span>/g)].length, 2, 'each host keeps its image role, its name and its hidden state');
  const seal = svgs.length > 0 ? sealOf(svgs[0][4])[1] : '';
  assert.ok(seal.startsWith('M10.49 1.74Q'), 'the artboard\'s seal');
  assert.deepEqual(hits(seal), ['src/renderer/verified-badge.js'], 'the seal is drawn in ONE place');
  assert.deepEqual(files.filter((f) => /circle cx="12" cy="12" r="9"/.test(text[f]) && /class="verified"/.test(text[f])), [], 'no circle left inside a .verified host');
  // Both name hosts are filled by the component at load, and nothing else draws a badge.
  assert.deepEqual(hits('data-verified-badge'), ['src/renderer/verified-badge.css', 'src/renderer/verified-badge.js']);
});

// ---- MSGR-11.243-DESKTOP: the review nits of MSGR-30.3 (safety-numbers.ts verifiedPeers, chats-boundary.ts derive, groups.js avatar). ----
// Pre-fix red run: test/fixtures/verified-badge/prefix-red.mjs <base> MSGR-11.243 (retained/msgr-11-243-prefix-red.log).
/** A plain object over the (frozen) store: every method forwarded bound, `hook(name, args)` called first (it may throw). */
const around = (store, hook) => Object.fromEntries(Object.entries(store).map(([name, member]) => [name, typeof member === 'function' ? (...args) => { hook(name, args); return member.apply(store, args); } : member]));
const isAccountRead = (store, name, args) => args[0] === accountNamespace && args[1] === accountStateRecordId && (name === 'recordToken' || (name === 'get' && typeof store.recordToken !== 'function'));
/** A store whose ONE account-state record is observed: every recordToken() (readAccountState's per-call read; get() when the store has none) on it is counted. */
const watched = (store, seen) => around(store, (name, args) => { if (isAccountRead(store, name, args)) seen.reads++; });
const verifyBoth = async (f) => {
  f.h.clock.now += 1000;
  await f.h.phoneSends([{ v: 1, kind: 'verifySync', timestamp: f.h.clock.now, peerAci: alice, identityKey: pinnedOf(f, alice) },
    { v: 1, kind: 'verifySync', timestamp: f.h.clock.now, peerAci: bob, identityKey: pinnedOf(f, bob) }]);
  await f.settled('both verified');
};

test('MSGR-11.243 N1 (nit 1): the peer layer is built only once a candidate has a verify:<aci> key; an idle poll builds none, and a null or throwing layer still verifies nobody', async () => {
  const { f } = await pinnedAlice();
  try {
    let peerCalls = 0;
    const counted = createSafetyNumbers(safetyPorts(f, { peers: () => { peerCalls++; return f.peerLayer(); } }));
    assert.deepEqual([...counted.verifiedPeers([alice, bob])], [], 'nobody verified');
    assert.equal(peerCalls, 0, 'no verify key, so no PeerSessions is built for the poll');
    // Positive control: the counter is live, and a verified peer is answered with ONE layer.
    f.h.clock.now += 1000;
    await f.h.phoneSends([{ v: 1, kind: 'verifySync', timestamp: f.h.clock.now, peerAci: alice, identityKey: pinnedOf(f, alice) }]); await f.settled('phone verified');
    assert.deepEqual([...counted.verifiedPeers([alice, bob])], [alice]);
    assert.equal(peerCalls, 1, 'exactly one peers() call for the poll');
    // Fail-closed controls, unchanged: a layer that is null or throws verifies nobody although a candidate has a verify key.
    for (const peers of [() => null, () => { throw new Error('peer layer down'); }]) {
      assert.deepEqual([...createSafetyNumbers(safetyPorts(f, { peers })).verifiedPeers([alice, bob])], []);
    }
  } finally { await f.cleanup(); }
});

test('MSGR-11.243 N2 (nit 2): verifiedPeers() reads the account state ONCE per call however many peers are verified, and status() still reads verify:<aci> lazily', async () => {
  const f = await messagesFixture({ safety: true });
  try {
    const aliceRef = await f.ref(ALICE);
    await f.call('messages.send', { ref: aliceRef, text: 'quartz-reads-alice', quoteRef: '' }); await f.settled('Alice pinned');
    await f.call('messages.send', { ref: await f.ref('Book club'), text: 'quartz-reads-group', quoteRef: '' }); await f.settled('Bob pinned by the group hand-off');
    for (const n of [1, 2]) await f.reads(f.device(alice, n));
    await verifyBoth(f);
    const seen = { reads: 0 };
    const ready = () => { const r = safetyPorts(f).ready(); return r && { ctx: r.ctx, store: watched(r.store, seen) }; };
    const counted = createSafetyNumbers(safetyPorts(f, { ready }));
    assert.deepEqual([...counted.verifiedPeers([alice, bob])].sort(), [alice, bob].sort(), 'both answered');
    assert.ok(seen.reads >= 1, 'positive control: the account-state read is observed');
    assert.equal(seen.reads, 1, 'ONE account-state read for both candidates');
    assert.equal((await f.call('safety.status', { ref: aliceRef })).state, 'verified', 'safety.status is the same rule');
    // No behavior change: with a change open, status() answers 'changed' without ever reading the (here unreadable) account state.
    await f.h.store().put('inbox', changeRecordId(alice), { format: 'msgr-identity-change/1', candidate: '', at: f.h.clock.now });
    const unreadableStore = (store) => around(store, (name, args) => { if (isAccountRead(store, name, args) || name === 'recordToken') throw new Error('account state unreadable'); });
    const unreadable = createSafetyNumbers(safetyPorts(f, { ready: () => { const r = safetyPorts(f).ready(); return r && { ctx: r.ctx, store: unreadableStore(r.store) }; } }));
    assert.equal(unreadable.status(aliceRef).state, 'changed', 'the verify key is read only when no change is open');
  } finally { await f.cleanup(); }
});

test('MSGR-11.243 N3 (nit 3): a direct row that is also a picker contact is asked about ONCE: the verifiedPeers() list has no duplicate, and the answers are unchanged', async () => {
  const { f } = await pinnedAlice();
  try {
    const asked = [];
    const reader = { verifiedPeers: (acis) => { asked.push([...acis]); return new Set([alice]); } };
    const handlers = chatsBoundary(() => f.h.chats, () => f.h.clock.now, () => 0, () => null, () => reader);
    const call = (channel, payload = {}) => dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel, payload });
    const rows = await rowsOf(f, call);
    assert.equal(asked.length, 1, 'ONE read per chats.status');
    const list = asked[0];
    assert.equal(list.filter((aci) => aci === alice).length, 1, 'Alice (a direct row AND a picker contact) appears once');
    assert.equal(new Set(list).size, list.length, 'no aci twice');
    assert.ok(list.includes(bob) && !list.includes(f.h.ctx.aci), 'a contact-only peer is asked; this account\'s own aci never');
    // Controls: the answers are what they were.
    assert.equal(rowFor(rows, ALICE).verified, true, 'Alice\'s row');
    assert.deepEqual((await contactsOf(f, call)).map((c) => [c.name, c.verified]).sort(), [['', false], [ALICE, true]], 'Alice\'s picker contact');
  } finally { await f.cleanup(); }
});

test('MSGR-11.243 N4 (nit 4 declined): the Add members avatar tint keeps chats.js\'s answer for c.ref, and the call site says why a shared tint key was not added', async () => {
  const lines = (await read('src/renderer/groups.js')).split('\n');
  const at = lines.findIndex((line) => line.trim() === 'const avatar = avatarOf(c.ref, name.textContent);');
  assert.ok(at > 0, 'the avatarOf(c.ref, ...) call is still the picker row\'s avatar');
  const above = [];
  for (let i = at - 1; i >= 0 && lines[i].trim().startsWith('//'); i--) above.unshift(lines[i].trim());
  const note = above.join(' ');
  assert.match(note, /MSGR-11\.243-DESKTOP nit 4 declined/, 'the decline is a comment directly above the call');
  assert.match(note, /no aci/); assert.match(note, /per-launch contact ref/);
});
