// MSGR-15.2-DESKTOP through the verbatim renderer scripts (fixtures/chats/chats-ui.mjs `safety: true, composer: true`: ui.js +
// chats.js + compose.js + safety.js in one vm context) over the production dispatcher and the real message path
// (fixtures/messages/harness.mjs `safety: true`). Waits are on the scripts' own data-* signals (until(), bounded and named).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { IdentityKeyPair } from '@signalapp/libsignal-client';
import { attachmentsFixture, plaintextOf } from './fixtures/attachments/harness.mjs';
import { loadChatsUi } from './fixtures/chats/chats-ui.mjs';
import { loadSearchUi } from './fixtures/search/search-ui.mjs';
import { alice, bob, messagesFixture } from './fixtures/messages/harness.mjs';
import { peerDevice, textDoc } from './fixtures/messages/peers.mjs';

const ALICE = 'Alice Liddell';
const ui = (f) => loadChatsUi((channel, payload) => f.call(channel, JSON.parse(JSON.stringify(payload))), { safety: true, composer: true });
const loads = (c) => Number(c.by('safety').dataset.loads ?? 0);
/** Opens Alice's chat in the UI; resolves once safety.js rendered its first answer for it. */
async function openAlice(f) {
  const c = await ui(f);
  await c.rendered(1);
  await c.until(() => c.row(ALICE) !== null, 'Alice listed');
  c.row(ALICE).click();
  await c.until(() => loads(c) >= 1, 'first safety.status answered');
  return c;
}
const shown = (c) => ({ groups: c.by('safety-digits').children.map((g) => g.textContent), state: c.by('safety-state').textContent,
  verify: !c.by('safety-verify').hidden, changed: !c.by('safety-changed').hidden, accept: !c.by('safety-accept').disabled,
  badge: !c.by('conversation-verified').hidden, qr: !c.by('safety-qr').hidden });
const invoked = (c, channel) => c.calls.filter((x) => x.channel === channel).map((x) => JSON.parse(x.payload));

async function pinnedFixture() {
  const f = await messagesFixture({ safety: true });
  await f.call('messages.send', { ref: await f.ref(ALICE), text: 'pin first', quoteRef: '' });
  await f.settled('pinned');
  for (const n of [1, 2]) await f.reads(f.device(alice, n));
  return f;
}

test('AC1 the details show the 60 digits as 12 groups of 5 and paint the QR module matrix, one dark square per dark module', async () => {
  const f = await pinnedFixture();
  try {
    const c = await openAlice(f), s = await f.call('safety.status', { ref: await f.ref(ALICE) }), view = shown(c);
    assert.equal(view.groups.length, 12);
    assert.ok(view.groups.every((g) => /^\d{5}$/.test(g)));
    assert.equal(view.groups.join(''), s.digits, 'exactly the number the main process derived');
    assert.deepEqual([view.state, view.verify, view.changed, view.badge, view.qr], ['Not verified', true, false, false, true]);
    const fills = c.by('safety-qr').fills, dark = s.qr.split('').filter((ch) => ch === '1').length;
    assert.equal(fills[0][0], '#EEF1EC', 'the light quiet zone first');
    assert.equal(fills.filter(([color]) => color === '#111A00').length, dark);
  } finally { await f.cleanup(); }
});

test('AC1 Mark as verified acts only on a trusted activation, sends the digits shown, then the state and header badge say Verified', async () => {
  const f = await pinnedFixture();
  try {
    const c = await openAlice(f), groups = shown(c).groups;
    c.by('safety-verify').dispatch('click');
    c.by('safety-verify').dispatch('click', { isTrusted: false });
    await c.idle();
    assert.deepEqual(invoked(c, 'safety.verify'), [], 'a scripted click verifies nothing');
    const before = loads(c);
    c.by('safety-verify').dispatch('click', { isTrusted: true });
    await c.until(() => loads(c) > before, 'reloaded after verify');
    assert.deepEqual(invoked(c, 'safety.verify'), [{ ref: await f.ref(ALICE), digits: groups.join('') }]);
    const view = shown(c);
    assert.deepEqual([view.state, view.verify, view.badge], ['Verified', false, true]);
  } finally { await f.cleanup(); }
});

test('AC2 a changed identity shows the warning with Accept; the composer says the message is held; a trusted Accept clears both', async () => {
  const f = await pinnedFixture();
  try {
    const ref = await f.ref(ALICE), s = await f.call('safety.status', { ref });
    await f.call('safety.verify', { ref, digits: s.digits }); await f.settled('verified');
    const c = await openAlice(f);
    assert.equal(shown(c).badge, true);
    const identity = Buffer.from(IdentityKeyPair.generate().serialize());
    f.accounts.set(alice, [1, 2].map((d) => peerDevice({ aci: alice, deviceId: d, identity, registrationId: 8000 + d })));
    await f.call('messages.send', { ref, text: 'discovers the change', quoteRef: '' }); await f.settled('change discovered');
    // The composer's own send is held: said in #composer-note (role=status).
    const field = c.by('composer-field');
    field.value = 'quartz-safety-ui-held'; field.dispatch('input');
    await c.until(() => !c.by('composer-send').disabled, 'Send enabled');
    c.by('composer-send').click();
    await c.until(() => c.by('composer').dataset.state === 'held', 'the send answered held');
    assert.match(c.by('composer-note').textContent, /safety number .*changed/i);
    assert.equal(c.by('composer-note').hidden, false);
    const before = loads(c);
    c.tick();
    await c.until(() => loads(c) > before, 'the periodic re-read');
    const view = shown(c);
    assert.deepEqual([view.state, view.changed, view.accept, view.badge, view.verify], ['Changed', true, true, false, false]);
    const fresh = await f.call('safety.status', { ref });
    assert.equal(view.groups.join(''), fresh.digits, 'the NEW safety number is shown');
    c.by('safety-accept').dispatch('click');
    await c.idle();
    assert.deepEqual(invoked(c, 'safety.accept'), [], 'a scripted click accepts nothing');
    const at = loads(c);
    c.by('safety-accept').dispatch('click', { isTrusted: true });
    await c.until(() => loads(c) > at, 'reloaded after accept');
    assert.deepEqual(invoked(c, 'safety.accept'), [{ ref, digits: fresh.digits }]);
    const after = shown(c);
    assert.deepEqual([after.state, after.changed, after.badge], ['Not verified', false, false], 'accepted, not verified');
  } finally { await f.cleanup(); }
});

test('AC2 a held ATTACHMENT and a held EDIT are each said in the composer (#composer-note), not only in Details', async () => {
  const a = await attachmentsFixture({ safety: true }), f = a.f;
  try {
    const ref = await f.ref(ALICE);
    await f.call('messages.send', { ref, text: 'pin first', quoteRef: '' }); await f.settled('pinned');
    for (const n of [1, 2]) await f.reads(f.device(alice, n));
    const s = await f.call('safety.status', { ref });
    await f.call('safety.verify', { ref, digits: s.digits }); await f.settled('verified');
    const identity = Buffer.from(IdentityKeyPair.generate().serialize());
    f.accounts.set(alice, [1, 2].map((d) => peerDevice({ aci: alice, deviceId: d, identity, registrationId: 8000 + d })));
    await f.call('messages.send', { ref, text: 'discovers the change', quoteRef: '' }); await f.settled('change discovered');
    const since = f.puts(alice).length;
    const view = await loadSearchUi(a, { composer: true });
    await view.rendered(1);
    const node = view.by('composer'), note = view.by('composer-note'), field = view.by('composer-field');
    const loads = view.signals.transcript.length; view.row(ALICE).click();
    await view.until(() => view.signals.transcript.length > loads, 'Alice opened');
    // Attachment (the main-process picker): taken, held, and said in the composer.
    const path = a.userFile('held.pdf'); await writeFile(path, plaintextOf(2048)); a.dialogs.pickPath = path;
    view.by('composer-attach').click();
    await view.until(() => node.dataset.attachments === '1', 'attachment answered');
    assert.equal(node.dataset.attachState, 'held');
    assert.deepEqual([note.hidden, /^Attachment not sent yet: the safety number .*changed/.test(note.textContent)], [false, true], note.textContent);
    // Edit (Up in the empty field edits the newest own message): edit mode ends, and the hold is said.
    for (let i = 0; i < 10 && !view.by('transcript').children.some((n) => n.className === 'msg-own' && n.dataset.editable === 'true'); i++) {
      await view.until(() => view.timers.length > 0, 'a re-derive armed'); view.tick(); await view.idle();
    }
    field.dispatch('keydown', { key: 'ArrowUp' });
    assert.equal(node.dataset.mode, 'edit');
    field.value = 'quartz-safety-edit-held'; field.dispatch('input');
    field.dispatch('keydown', { key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13 });
    await view.until(() => node.dataset.edits === '1', 'edit answered');
    assert.deepEqual([node.dataset.state, node.dataset.mode, note.hidden], ['held', 'compose', false]);
    assert.match(note.textContent, /^Edit not sent yet: the safety number .*changed/);
    await f.settled('held');
    assert.deepEqual(f.puts(alice).slice(since), [], 'nothing left for Alice');
  } finally { await a.cleanup(); }
});

test('AC2 a held GROUP text says a member\'s number changed and that it is accepted in that member\'s own chat, not in the group\'s Details', async () => {
  const f = await messagesFixture({ safety: true });
  try {
    const group = await f.ref('Book club');
    await f.call('messages.send', { ref: group, text: 'quartz-safety-group-first', quoteRef: '' });
    await f.settled('Bob pinned by the hand-off');
    const pinned = f.h.store().get('inbox', `peer-identity/${bob}`)?.value;
    await f.h.phoneSends([{ v: 1, kind: 'verifySync', timestamp: f.h.clock.now, peerAci: bob, identityKey: pinned }]);
    await f.settled('Bob verified');
    const fresh = peerDevice({ aci: bob, deviceId: 1, identity: Buffer.from(IdentityKeyPair.generate().serialize()), registrationId: 8101 });
    f.accounts.set(bob, [fresh]);
    await f.pairWith(fresh);
    await f.deliver([await f.frame(fresh, textDoc(f.h.clock.now, 'bob under a new key'))]);
    f.h.clock.now += 1000;
    const c = await ui(f);
    await c.rendered(1);
    await c.until(() => c.row('Book club') !== null, 'group listed');
    c.row('Book club').click();
    const field = c.by('composer-field');
    field.value = 'quartz-safety-ui-group-held'; field.dispatch('input');
    await c.until(() => !c.by('composer-send').disabled, 'Send enabled');
    c.by('composer-send').click();
    await c.until(() => c.by('composer').dataset.state === 'held', 'the group send answered held');
    const note = c.by('composer-note');
    assert.equal(note.hidden, false);
    assert.match(note.textContent, /someone in this group changed/);
    assert.match(note.textContent, /Open your chat with them/);
    assert.doesNotMatch(note.textContent, /with this contact/, 'never the direct-chat wording a group\'s Details cannot answer');
    assert.equal(c.by('safety').hidden, true, 'the group\'s Details still has no safety section');
  } finally { await f.cleanup(); }
});

test('the help line shows only with a number and a code; the digits group keeps its static label (the spans are read once)', async () => {
  const f = await messagesFixture({ safety: true });
  try {
    // Before any pin: unavailable, no digits, no code, no help asking to compare them.
    let c = await openAlice(f);
    assert.deepEqual([c.by('safety').hidden, c.by('safety-qr').hidden, c.by('safety-help').hidden], [false, true, true]);
    assert.equal(c.by('safety-digits').getAttribute('aria-label'), 'Safety number');
    await f.call('messages.send', { ref: await f.ref(ALICE), text: 'pin first', quoteRef: '' }); await f.settled('pinned');
    const before = loads(c);
    c.tick();
    await c.until(() => loads(c) > before, 'the periodic re-read');
    assert.deepEqual([c.by('safety-qr').hidden, c.by('safety-help').hidden], [false, false], 'now a number and a code to compare');
    assert.equal(shown(c).groups.length, 12);
    assert.equal(c.by('safety-digits').getAttribute('aria-label'), 'Safety number', 'never the 60 digits again in the label');
    const css = await readFile(new URL('../src/renderer/workspace.css', import.meta.url), 'utf8');
    assert.match(css, /\.safety-qr \{[^}]*image-rendering: pixelated/, 'the QR modules stay sharp when the canvas is scaled (as .link-qr-code)');
  } finally { await f.cleanup(); }
});

test('the section is for direct chats only: a group shows none and asks nothing; every visual value lives in workspace.css', async () => {
  const f = await pinnedFixture();
  try {
    const c = await ui(f);
    await c.rendered(1);
    await c.until(() => c.row('Book club') !== null, 'group listed');
    c.row('Book club').click();
    await c.idle();
    assert.equal(c.by('safety').hidden, true);
    assert.deepEqual(invoked(c, 'safety.status'), []);
    const [script, html, css] = await Promise.all(['safety.js', 'index.html', 'workspace.css'].map((file) => readFile(new URL(`../src/renderer/${file}`, import.meta.url), 'utf8')));
    assert.doesNotMatch(script, /#[0-9a-f]{3,8}\b|\b\d+px\b|style\./i, 'no product value in the script');
    const section = html.slice(html.indexOf('<section id="safety"'), html.indexOf('</section>', html.indexOf('<section id="safety"')));
    assert.doesNotMatch(section, /style=/, 'no inline style in the markup');
    for (const name of ['--ws-safety-qr-max', '--ws-safety-columns', '--ws-safety-digits-size']) assert.match(css, new RegExp(`${name}:`), name);
    const linkCss = await readFile(new URL('../src/renderer/link.css', import.meta.url), 'utf8');
    for (const name of ['--link-qr-light', '--link-qr-dark']) assert.match(linkCss, new RegExp(`${name}:`), `the QR pair lives in link.css: ${name}`);
    assert.match(script, /'--link-qr-light'/); assert.match(script, /'--link-qr-dark'/);
    assert.match(css, /\.safety-digits \{[^}]*font-family: var\(--font-mono\)/, 'the digits in the mono token font');
  } finally { await f.cleanup(); }
});

// MSGR-11.92-DESKTOP fast-follow regressions (review nits of MSGR-15.2-DESKTOP). Pre-fix red run retained as
// fixtures/safety/retained/msgr-11-92-prefix-red.log (fixtures/safety/prefix-red-msgr-11-92.mjs).
/** The UI over the production dispatcher, with a switch that makes the named channels reject (the bridge's failure shape). */
async function failingUi(f) {
  const failing = new Set();
  const c = await loadChatsUi((channel, payload) => (failing.has(channel) ? Promise.reject(new Error('unavailable'))
    : f.call(channel, JSON.parse(JSON.stringify(payload)))), { safety: true, composer: true });
  await c.rendered(1);
  await c.until(() => c.row(ALICE) !== null, 'Alice listed');
  c.row(ALICE).click();
  await c.until(() => loads(c) >= 1, 'first safety.status answered');
  return { c, failing };
}
/** document.activeElement's id (an id, never the node: a failed assertion must not diff the whole fake DOM graph). */
const focusedId = (c) => c.document.activeElement?.id ?? null;
/** Fires the periodic re-read and waits until it was answered (and the next one armed). */
async function reread(c, name) {
  await c.idle();
  const before = loads(c);
  c.tick();
  await c.until(() => loads(c) > before, name);
  await c.idle();
}
/** Verified, then Alice re-registers and a send discovers it: the change is recorded. */
async function changeAlice(f, ref) {
  const s = await f.call('safety.status', { ref });
  if (s.state !== 'verified') { await f.call('safety.verify', { ref, digits: s.digits }); await f.settled('verified'); }
  const identity = Buffer.from(IdentityKeyPair.generate().serialize());
  f.accounts.set(alice, [1, 2].map((d) => peerDevice({ aci: alice, deviceId: d, identity, registrationId: 8000 + d })));
  await f.call('messages.send', { ref, text: 'discovers the change', quoteRef: '' }); await f.settled('change discovered');
}

test('MSGR-11.92 N4 a failed periodic re-read keeps the shown number and the changed warning; a later answer re-renders; a chat switch still clears', async () => {
  const f = await pinnedFixture();
  try {
    const ref = await f.ref(ALICE);
    const { c, failing } = await failingUi(f);
    await changeAlice(f, ref);
    await reread(c, 'the re-read that shows the change');
    const view = shown(c);
    assert.deepEqual([view.state, view.changed, view.groups.length], ['Changed', true, 12]);
    failing.add('safety.status');
    await reread(c, 'the failed re-read');
    assert.equal(c.by('safety').hidden, false, 'the section stays shown');
    assert.equal(c.by('safety-changed').hidden, false, 'the changed-identity warning stays shown');
    assert.equal(c.by('safety').dataset.state, 'changed', 'the last rendered state is unchanged');
    assert.deepEqual(shown(c), view, 'the same digits, state and actions');
    // Accepted in the main process while the reads failed: the next answered read renders it.
    failing.delete('safety.status');
    const s = await f.call('safety.status', { ref });
    assert.equal((await f.call('safety.accept', { ref, digits: s.digits })).done, true); await f.settled('accepted');
    await reread(c, 'the answered re-read');
    assert.deepEqual([shown(c).state, shown(c).changed, c.by('safety').dataset.state], ['Not verified', false, 'unverified']);
    // The control: a switch to a chat without a safety number still clears the section.
    c.row('Book club').click();
    await c.idle();
    assert.deepEqual([c.by('safety').hidden, c.by('safety').dataset.state], [true, 'none']);
  } finally { await f.cleanup(); }
});

test('MSGR-11.92 N4 a failed re-read never keeps claiming Verified: the badge hides and the state row says unknown, the digits stay', async () => {
  const f = await pinnedFixture();
  try {
    const ref = await f.ref(ALICE);
    const { c, failing } = await failingUi(f);
    const s = await f.call('safety.status', { ref });
    assert.equal((await f.call('safety.verify', { ref, digits: s.digits })).done, true); await f.settled('verified');
    await reread(c, 'the re-read that shows Verified');
    const view = shown(c);
    assert.deepEqual([view.state, view.badge, view.groups.length], ['Verified', true, 12]);
    failing.add('safety.status');
    await reread(c, 'the failed re-read');
    assert.equal(c.by('conversation-verified').hidden, true, 'the verified badge is not kept through a failed read');
    assert.equal(c.by('safety-state').textContent, 'Not available yet', 'the state row no longer says Verified');
    assert.deepEqual(shown(c).groups, view.groups, 'the digits shown stay');
    assert.equal(c.by('safety').hidden, false, 'the section stays shown');
    // The next answered read renders Verified again.
    failing.delete('safety.status');
    await reread(c, 'the answered re-read');
    assert.deepEqual([shown(c).state, shown(c).badge], ['Verified', true]);
  } finally { await f.cleanup(); }
});

test('MSGR-11.92 N3 a trusted Mark as verified / Accept that hides its own button moves focus to the safety section; a refused one keeps it on the button', async () => {
  const f = await pinnedFixture();
  try {
    const ref = await f.ref(ALICE);
    const { c, failing } = await failingUi(f);
    const verify = c.by('safety-verify'), accept = c.by('safety-accept');
    // Refused: the button stays shown, so focus stays on it.
    failing.add('safety.verify');
    verify.focus();
    let at = loads(c);
    verify.dispatch('click', { isTrusted: true });
    await c.until(() => loads(c) > at, 'reloaded after the refused verify');
    assert.deepEqual([verify.hidden, focusedId(c)], [false, 'safety-verify'], 'a refused verify keeps focus on its shown button');
    // Done: the re-render hides Mark as verified; focus moves to the section, never left on the hidden button.
    failing.delete('safety.verify');
    at = loads(c);
    verify.dispatch('click', { isTrusted: true });
    await c.until(() => loads(c) > at, 'reloaded after verify');
    assert.equal(verify.hidden, true);
    assert.equal(focusedId(c), 'safety', 'focus on the section that now says Verified');
    // Accept hides the changed warning (and the Accept in it): focus moves to the section too.
    await changeAlice(f, ref);
    await reread(c, 'the re-read that shows the change');
    assert.equal(shown(c).changed, true);
    accept.focus();
    at = loads(c);
    accept.dispatch('click', { isTrusted: true });
    await c.until(() => loads(c) > at, 'reloaded after accept');
    assert.equal(c.by('safety-changed').hidden, true);
    assert.equal(focusedId(c), 'safety', 'focus on the section, not the hidden Accept');
    const html = await readFile(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
    assert.match(html, /<section id="safety" [^>]*tabindex="-1"/, 'the section takes programmatic focus only (not in the Tab order)');
  } finally { await f.cleanup(); }
});

test('MSGR-11.92 N5 the safety digits size references --ws-name-size instead of repeating its literal', async () => {
  const css = await readFile(new URL('../src/renderer/workspace.css', import.meta.url), 'utf8');
  assert.equal(/--ws-safety-digits-size:\s*([^;]+);/.exec(css)?.[1], 'var(--ws-name-size)', 'a reference, never the repeated literal');
  assert.equal(css.match(/--ws-name-size:/g)?.length, 1, '--ws-name-size is declared once');
  assert.match(css, /\.safety-digits \{[^}]*font-size: var\(--ws-safety-digits-size\)/);
});
