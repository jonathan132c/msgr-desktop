import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createMailbox } from '../dist/main/outbox.js';
import { names, toastFixture, titles, bodyOf, textOf } from './fixtures/toasts/toasts-ui.mjs';
import { peerDevice } from './fixtures/messages/peers.mjs';
import { composeDisappearing } from './fixtures/disappearing/state.mjs';
import { chunkSnapshot, vector } from './fixtures/sync/phone.mjs';
import { within } from './fixtures/unlink/harness.mjs';

const use = async (run) => { const f = await toastFixture(); try { await run(f); } finally { await f.cleanup(); } };
// Node identity is asserted with ===: a failing strict-equal diff over the cyclic fake DOM never finishes rendering.
const same = (actual, expected, message) => assert.ok(actual === expected, message);
const select = (v) => v.rows.children.filter((r) => r.getAttribute('aria-selected') === 'true').map((r) => r.dataset.title);
const newest = async (f, v, who = 'mara', text = 'Are you still up for coffee at 4?') => { await f.receive(who, text); await v.poll(); return v.card(who); };
const answered = (v, n = 1) => v.until(() => v.by('toasts').dataset.sends === String(n), `quick reply ${n} answered`);
const gate = () => {
  let enter, release;
  const entered = new Promise((r) => { enter = r; }), held = new Promise((r) => { release = r; });
  return { entered, held, enter, release };
};

test('AC1-focused-arrival and AC1-open-active-column', () => use(async (f) => {
  const v = await f.load(); await v.open('union');
  const card = await newest(f, v);
  assert.equal(v.cards().length, 1, 'one focused-arrival toast'); assert.ok(card, 'Mara arrival creates a toast');
  assert.deepEqual(titles(v), [names.mara]); assert.equal(bodyOf(card), 'Are you still up for coffee at 4?');
  assert.equal(card.dataset.toastChat, v.row(names.mara).dataset.ref);
  assert.deepEqual([card.getAttribute('role'), card.getAttribute('aria-live')], ['status', 'polite']);
  const loaded = v.signals.transcript.length; card.children[0].click();
  await v.until(() => v.signals.transcript.length > loaded, 'Open loads Mara through row navigation'); await v.idle();
  assert.deepEqual(select(v), [names.mara]); assert.equal(v.cards().length, 0);
  assert.deepEqual(v.columns.children.map((c) => c.dataset.ref), [v.row(names.mara).dataset.ref]);
  assert.equal(v.log('mara').children.filter((n) => textOf(n) === 'Are you still up for coffee at 4?').length, 1);
}));

for (const mode of ['single', 'active-column', 'inactive-column']) test(`AC2-${mode}`, () => use(async (f) => {
  const v = await f.load(); await v.open('mara');
  if (mode !== 'single') { v.by('multi-toggle').click(); await v.add('union'); if (mode === 'active-column') await v.open('mara'); }
  const selected = select(v), union = v.log('union')?.textContent;
  await newest(f, v, 'mara', 'incoming in my column');
  assert.equal(v.cards().length, 0);
  assert.equal(v.log('mara').children.filter((n) => textOf(n) === 'incoming in my column').length, 1, 'incoming message appended to its open column');
  assert.deepEqual(select(v), selected);
  if (mode !== 'single') assert.equal(v.log('union').textContent, union);
  if (mode === 'inactive-column') {
    const kept = v.log('mara').children[0]; await v.activate('mara');
    same(v.log('mara').children[0], kept, 'hand-back keeps the received node');
    assert.equal(kept.children[0].children[0].textContent, 'incoming in my column');
  }
}));

for (const mode of ['blurred', 'hidden']) test(`AC3-${mode}`, () => use(async (f) => {
  const v = await f.load(); await v.open('union');
  const hide = mode === 'hidden' ? v.setHidden : (hidden) => v.setFocus(!hidden);
  hide(true); await newest(f, v); assert.equal(v.cards().length, 0);
  hide(false); await v.idle(); await v.poll(); assert.equal(v.cards().length, 0, 'no toast on focus return');
  assert.match(v.row(names.mara).getAttribute('aria-label'), /1 unread/);
  await newest(f, v, 'mara', 'subsequent foreground'); assert.equal(bodyOf(v.card('mara')), 'subsequent foreground');
}));

test('AC3-focus-read-race and return without a background poll', () => use(async (f) => {
  const v = await f.load(); await v.open('union');
  v.setFocus(false); await f.receive('mara', 'background without polling'); v.setFocus(true); await v.idle(); await v.poll();
  assert.equal(v.cards().length, 0);
  const held = gate(); let entered = false;
  f.intercept = async (channel, payload, next) => {
    if (channel === 'messages.list' && !entered) { entered = true; held.enter(); await held.held; } return next();
  };
  await f.receive('mara', 'read across blur');
  const polling = v.poll();
  try { await within(held.entered, 'arrival list response held'); v.setFocus(false); v.setFocus(true); }
  finally { held.release(); await polling; }
  await v.idle(); f.intercept = null;
  assert.equal(v.cards().length, 0, 'an outstanding read cannot announce across a focus epoch');
  await newest(f, v, 'mara', 'after catch-up'); assert.equal(bodyOf(v.card('mara')), 'after catch-up');
}));

for (const channel of ['chats.status', 'chats.list', 'messages.list']) test(`AC3-failed-focus-catch-up: ${channel} retries consume background arrivals`, () => use(async (f) => {
  const v = await f.load(); await v.open('union');
  v.setFocus(false); await v.idle();
  await f.receive('mara', 'background while polling is throttled');
  let refused = 0;
  f.intercept = (ch, _p, next) => {
    if (ch === channel) { refused++; return Promise.reject(new Error('controlled catch-up read failure')); }
    return next();
  };
  const polls = v.signals.rows.length;
  v.setFocus(true);
  await v.until(() => v.signals.rows.length > polls, 'focus catch-up poll answered'); await v.idle();
  assert.ok(refused > 0, `${channel} failed on the catch-up path`);
  assert.equal(v.cards().length, 0);
  f.intercept = null; await v.poll();
  assert.equal(v.cards().length, 0, 'a successful retry consumes the background window without announcing it');
  assert.match(v.row(names.mara).getAttribute('aria-label'), /1 unread/);
  await newest(f, v, 'mara', 'new foreground arrival');
  assert.equal(bodyOf(v.card('mara')), 'new foreground arrival', 'suppression ends after the successful catch-up');
}));

test('AC4-aggregate-reorder and AC4-fourth-chat-evicts-oldest', () => use(async (f) => {
  const v = await f.load(); await v.open('union'); const first = await newest(f, v);
  const field = v.reply('mara', 'keep this reply'); field.focus(); await newest(f, v, 'dad', 'Call when you can');
  await newest(f, v, 'mara', 'I can bring the draft');
  same(v.card('mara'), first, 'the Mara card is updated in place'); same(v.card('mara').children[2].children[0], field, 'the reply field survives');
  assert.equal(field.value, 'keep this reply'); same(v.focused(), field, 'aggregation preserves reply focus');
  assert.equal(bodyOf(first), '2 new messages · I can bring the draft'); assert.deepEqual(titles(v), [names.mara, names.dad]);
  await newest(f, v, 'dad', 'Not urgent'); await newest(f, v, 'jonas', 'Free now'); await newest(f, v, 'priya', 'See you');
  assert.deepEqual(titles(v), [names.priya, names.jonas, names.dad]); same(v.card('mara'), null, 'the oldest (Mara) card dropped');
}));

for (const arrivals of [['dad', 'jonas', 'priya'], ['mara', 'dad', 'jonas', 'priya'], ['dad', 'jonas', 'priya', 'mara']]) {
  test(`AC4-between-polls: ${arrivals.join(' → ')} keeps the newest three chats`, () => use(async (f) => {
    const v = await f.load(); await v.open('union');
    for (const who of arrivals) await f.receive(who, `${who} between polls`);
    await v.poll();
    const kept = arrivals.slice().reverse().slice(0, 3);
    assert.deepEqual(titles(v), kept.map((who) => names[who]), 'toast order follows the rows\' activity order, including across pinned rows');
    for (const who of kept) assert.equal(bodyOf(v.card(who)), `${who} between polls`);
    for (const who of arrivals.filter((who) => !kept.includes(who))) same(v.card(who), null, 'only the oldest chat was evicted');
  }));
}

test('AC4-between-polls aggregation preserves the reply and orders by each chat’s latest arrival', () => use(async (f) => {
  const v = await f.load(); await v.open('union'); const card = await newest(f, v);
  const field = v.reply('mara', 'keep this batched reply'); field.focus();
  await f.receive('dad', 'first in batch'); await f.receive('mara', 'second in batch');
  await f.receive('mara', 'third in batch'); await f.receive('priya', 'last in batch'); await v.poll();
  assert.deepEqual(titles(v), [names.priya, names.mara, names.dad]);
  same(v.card('mara'), card, 'aggregation keeps the card'); same(card.children[2].children[0], field, 'aggregation keeps the reply field');
  same(v.focused(), field, 'batch ordering keeps focus'); assert.equal(field.value, 'keep this batched reply');
  assert.equal(bodyOf(card), '3 new messages · third in batch');
}));

test('arrival-deduplication: burst, duplicate envelope and unchanged revisions', () => use(async (f) => {
  const v = await f.load(); await v.open('union');
  const frame = await f.receive('mara', 'first', { duplicate: true }); await f.receive('mara', 'second'); await v.poll();
  assert.equal(bodyOf(v.card('mara')), '2 new messages · second');
  await f.deliver([frame]); await v.poll(); await v.poll(); assert.equal(bodyOf(v.card('mara')), '2 new messages · second');
  assert.equal((await f.transcript(names.mara)).length, 2);
}));

test('arrival identity follows append sequence when sender timestamps arrive out of order', () => use(async (f) => {
  const start = f.h.clock.now;
  await f.receive('mara', 'initial newer timestamp');
  const v = await f.load(); await v.open('union');
  for (const [offset, body] of [[500, 'first later receive'], [250, 'second later receive']]) {
    await f.receive('mara', '', { doc: { v: 1, kind: 'text', timestamp: start + offset, body } });
    await v.poll(); assert.equal(bodyOf(v.card('mara')), body, 'both the first scan and later scans identify the appended incoming message');
    v.card('mara').children[1].click(); await v.poll(); assert.equal(v.cards().length, 0, 'an unchanged window never repeats that arrival');
  }
}));

test('AC5-expiry-boundary', () => use(async (f) => {
  const v = await f.load(); await v.open('union'); await newest(f, v); const card = v.card('mara');
  await v.advance(5999); same(v.card('mara'), card, 'shown at 5999 ms');
  await v.advance(1); same(v.card('mara'), null, 'actual expiry callback at 6000 ms, no dismissal action');
}));

test('AC5-pause-reasons and AC5-resume-remaining-time', () => use(async (f) => {
  const v = await f.load(); await v.open('union'); const card = await newest(f, v);
  await v.advance(2000); card.dispatch('pointerenter'); const field = card.children[2].children[0]; field.focus();
  await v.advance(6000); same(v.card('mara'), card, 'hover and empty focused reply pause');
  card.dispatch('pointerleave'); await v.advance(6000); same(v.card('mara'), card, 'focus remains a pause');
  v.reply('mara', 'draft'); v.by('search-field').focus(); await v.advance(6000); same(v.card('mara'), card, 'text remains a pause');
  v.reply('mara', ''); await v.advance(3999); same(v.card('mara'), card, 'the remaining time has not elapsed');
  await v.advance(1); same(v.card('mara'), null, 'only the remaining four seconds resumed');
}));

test('AC5-pause-reasons: hover alone pauses, with no reply focus or text', () => use(async (f) => {
  const v = await f.load(); await v.open('union'); const card = await newest(f, v);
  const field = card.children[2].children[0];
  await v.advance(2000); card.dispatch('pointerenter');
  assert.ok(v.focused() !== field && field.value === '', 'only the pointer pauses this card');
  await v.advance(6000); same(v.card('mara'), card, 'hover alone pauses');
  card.dispatch('pointerleave'); await v.advance(3999); same(v.card('mara'), card, 'the remaining time has not elapsed');
  await v.advance(1); same(v.card('mara'), null, 'leaving resumes only the remaining four seconds');
}));

// Review PRRT_kwDOVVY93c65y2_f: leaving the window hides and pauses the toasts; it never drops a card, its typed reply or
// its remaining lifetime (the design export: `toasts: s.focused ? ... : []` over unchanged state).
for (const mode of ['blurred', 'hidden']) {
  const away = (v, on) => (mode === 'hidden' ? v.setHidden(on) : v.setFocus(!on));
  test(`AC5-away-${mode}: the card and its half-typed reply survive leaving and returning`, () => use(async (f) => {
    const v = await f.load(); await v.open('union'); const card = await newest(f, v);
    const field = v.reply('mara', 'half typed'); field.focus();
    away(v, true); await v.idle();
    same(v.card('mara'), card, 'leaving the window keeps the card');
    assert.equal(v.by('toasts').dataset.away, 'true', 'the region is hidden while away');
    away(v, false); await v.idle();
    same(v.card('mara'), card, 'the same card is back on return'); same(card.children[2].children[0], field, 'the same reply field');
    assert.equal(field.value, 'half typed'); assert.equal(v.by('toasts').dataset.away, '', 'shown again on return');
  }));
  test(`AC5-away-${mode}: the lifetime freezes while away and only the remainder runs on return`, () => use(async (f) => {
    const v = await f.load(); await v.open('union'); const card = await newest(f, v);
    await v.advance(2000); away(v, true); await v.idle();
    await v.advance(6000); same(v.card('mara'), card, 'no expiry while away');
    away(v, false); await v.idle();
    await v.advance(3999); same(v.card('mara'), card, 'the remaining time has not elapsed');
    await v.advance(1); same(v.card('mara'), null, 'only the remaining four seconds resumed');
  }));
}
test('AC5-away: toasts.css hides the region while away', async () => {
  const css = await readFile(new URL('../src/renderer/toasts.css', import.meta.url), 'utf8');
  assert.match(css, /#toasts\[data-away="true"\]\s*\{[^}]*visibility:\s*hidden/);
});

// MSGR-11.163-DESKTOP N4: shipped-CSS rule level (the node:test DOM does no layout, as MSGR-11.85 N2), NOT a measured layout:
// the stack is bounded by the window less the inset on both edges and its cards may shrink to share it, so a lone card is never
// capped below the window (no per-card max-height); only the Open area scrolls, and #toasts itself stays an unclipped,
// click-through region. The measured half (a lone long card shown whole, three long cards inside the window) is the layout
// probe's 'toasts: a lone long toast ...' check (test/layout/toasts.mjs).
test('MSGR-11.163 N4: toasts.css bounds the stack to the window, cards shrink only to share it, and the Open area scrolls', async () => {
  const css = await readFile(new URL('../src/renderer/toasts.css', import.meta.url), 'utf8');
  const rules = (selector) => [...css.matchAll(new RegExp(`(?:^|\\n)${selector}\\s*\\{([^}]*)\\}`, 'g'))].map((m) => m[1]).join(';');
  assert.match(rules('#toasts'), /max-height:\s*calc\(100vh - 2 \* var\(--toast-inset\)\)/, 'the stack is bounded by the viewport minus the inset on both edges');
  assert.match(rules('\\.toast'), /min-height:\s*0/, 'cards may shrink to share the bounded stack');
  assert.doesNotMatch(rules('\\.toast'), /max-height/, 'no per-card cap: a lone long card keeps the whole window');
  assert.match(rules('\\.toast-open'), /overflow-y:\s*auto/, 'a long message scrolls inside its card');
  assert.match(rules('#toasts'), /pointer-events:\s*none/); assert.doesNotMatch(rules('#toasts'), /overflow/, 'no scroll container clips the cards’ shadow or entry');
});

// MSGR-11.163-DESKTOP N5: an untinted chat's toast avatar is the chat row's neutral pair; a tinted one keeps its tint.
test('MSGR-11.163 N5: an untinted row’s toast avatar is neutral like its row, a green row’s stays green', () => use(async (f) => {
  const css = await readFile(new URL('../src/renderer/toasts.css', import.meta.url), 'utf8');
  const base = /(?:^|\n)\.toast-avatar\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
  assert.match(base, /background:\s*var\(--color-raised\)/); assert.match(base, /(?:^|;)\s*color:\s*var\(--color-text\)/);
  assert.doesNotMatch(base, /--color-accent-soft|--color-accent\b/, 'no accent default for a chat whose row is neutral');
  assert.match(css, /\.toast-avatar\.tint-green\s*\{[^}]*background:\s*var\(--color-tint-green\)/, 'the green tint is kept');
  const v = await f.load(); await v.open('mara');
  const avatarOf = (card) => card.children[0].children[0];
  // A real arrival mirrors its row: no tint -> plain toast-avatar, else the row's own tint class.
  const card = await newest(f, v, 'dad', 'mirrors the row'), tint = v.row(names.dad).dataset.tint;
  assert.equal(avatarOf(card).className, tint ? `toast-avatar tint-${tint}` : 'toast-avatar');
  // Both cases, whatever per-launch tint the refs drew: the row's data-tint written as chats.js writes it ('' for Note to Self).
  for (const [who, rowTint, expected] of [['jonas', '', 'toast-avatar'], ['priya', 'green', 'toast-avatar tint-green']]) {
    const row = v.row(names[who]); row.dataset.tint = rowTint;
    v.by('toasts').dispatch('msgr:incoming', { detail: { ref: row.dataset.ref, messages: [{ text: `${who} words` }] } });
    assert.equal(avatarOf(v.cards()[0]).className, expected, `${who} (${rowTint || 'untinted'})`);
  }
}));

test('AC5-explicit-dismissal and stale callback cannot drop replacement', () => use(async (f) => {
  const v = await f.load(); await v.open('union'); const card = await newest(f, v);
  const stale = v.timers.find((t) => t.ms === 6000).fn; await newest(f, v, 'dad', 'Dad message');
  v.root.dispatch('keydown', { key: 'Escape' }); assert.deepEqual(titles(v), [names.mara]);
  card.children[1].click(); await newest(f, v, 'mara', 'replacement'); const replacement = v.card('mara');
  stale(); same(v.card('mara'), replacement, 'a cancelled callback cannot drop the replacement'); replacement.children[1].click(); assert.equal(v.cards().length, 0);
}));

for (const arrivals of [['dad', 'jonas'], ['mara', 'dad'], ['dad', 'mara']]) {
  test(`AC5-between-polls: Escape dismisses ${arrivals[1]} and keeps ${arrivals[0]}`, () => use(async (f) => {
    const v = await f.load(); await v.open('union');
    for (const who of arrivals) await f.receive(who, `${who} before Escape`);
    await v.poll();
    assert.deepEqual(titles(v), arrivals.slice().reverse().map((who) => names[who]));
    v.root.dispatch('keydown', { key: 'Escape' });
    assert.deepEqual(titles(v), [names[arrivals[0]]]); same(v.card(arrivals[1]), null, 'Escape removes the newest arrival in the batch');
  }));
}

for (const control of ['send-button', 'enter']) test(`AC6-${control} and reply-does-not-switch-columns`, () => use(async (f) => {
  const v = await f.load(); await v.open('union'); await newest(f, v);
  const selection = select(v), layout = v.columns.children.map((c) => c.dataset.ref);
  // Relay remains offline after the receive. The already-established peer session lets the send persist ciphertext in
  // the encrypted outbox before relay completion, then the peer decrypts it after the authenticated reconnect.
  f.h.disconnect(); await f.settled('relay disconnected');
  const field = v.reply('mara', 'On my way');
  if (control === 'enter') field.dispatch('keydown', { key: 'Enter' }); else v.card('mara').children[2].children[1].click();
  await answered(v); await f.settled('toast reply persisted'); await v.idle();
  same(v.card('mara'), null, 'the replied card is gone'); assert.deepEqual(select(v), selection); assert.deepEqual(v.columns.children.map((c) => c.dataset.ref), layout);
  assert.equal((await f.transcript(names.mara)).filter((m) => m.outgoing && m.text === 'On my way').length, 1);
  const outbox = createMailbox(() => f.h.store()).outbox().filter((e) => e.id.startsWith('message-') && e.destinationAci === f.peer('mara').aci && e.state === 'pending');
  assert.equal(outbox.length, 1); assert.equal(outbox[0].state, 'pending'); assert.ok(outbox[0].messages.length > 0, 'ciphertext outbox effect');
  await f.h.reconnect(); await f.settled('quick reply delivered');
  const docs = (await f.reads(f.peer('mara'))).map((d) => JSON.parse(d.text)).filter((d) => d.kind === 'text');
  assert.deepEqual(docs.map((d) => d.body), ['On my way']);
}));

test('reply-empty-ime-duplicate and controls never send accidentally', () => use(async (f) => {
  const v = await f.load(); await v.open('union'); await newest(f, v); const card = v.card('mara');
  const sends = () => v.calls.filter((c) => c.channel === 'messages.send');
  let field = v.reply('mara', '  '); field.dispatch('keydown', { key: 'Enter' }); assert.equal(sends().length, 0);
  field = v.reply('mara', 'On my way'); field.dispatch('compositionstart'); field.dispatch('keydown', { key: 'Enter' }); field.dispatch('compositionend');
  for (const extra of [{ isComposing: true }, { keyCode: 229 }, { shiftKey: true }, { altKey: true }, { ctrlKey: true }, { metaKey: true }]) field.dispatch('keydown', { key: 'Enter', ...extra });
  assert.equal(sends().length, 0);
  const hold = gate();
  f.intercept = async (channel, payload, next) => { if (channel === 'messages.send') { hold.enter(); await hold.held; } return next(); };
  card.children[2].children[1].click();
  try {
    await within(hold.entered, 'quick reply invocation held');
    field.dispatch('keydown', { key: 'Enter' }); card.children[2].children[1].click(); assert.equal(sends().length, 1);
  } finally { hold.release(); await answered(v); }
  await f.settled('held reply completed');
  assert.deepEqual(JSON.parse(sends()[0].payload), { ref: v.row(names.mara).dataset.ref, text: 'On my way', quoteRef: '' });
  f.intercept = null; await newest(f, v, 'mara', 'another'); v.reply('mara', 'never sent'); v.card('mara').children[1].click();
  await newest(f, v, 'mara', 'open only'); v.card('mara').children[0].click(); await v.idle(); assert.equal(sends().length, 1);
}));

test('reply-failure-retains-text: rejected invoke, production unsupported and stopped service', () => use(async (f) => {
  const v = await f.load(); await v.open('union'); await newest(f, v); const field = v.reply('mara', 'keep me');
  f.intercept = (ch, _p, next) => ch === 'messages.send' ? Promise.reject(new Error('controlled refusal')) : next();
  field.dispatch('keydown', { key: 'Enter' }); await answered(v);
  assert.equal(field.value, 'keep me'); assert.match(v.card('mara').textContent, /Couldn't send/);
  f.intercept = null;
  // The phone blocks Mara after this renderer snapshot, before it polls again. The production boundary refuses the send.
  const state = structuredClone(f.snapshot); state.conversations.find((c) => c.title === names.mara).blocked = true;
  await f.h.deliver(await f.h.frames(chunkSnapshot(Buffer.from(JSON.stringify(state)), { timestamp: vector.timestamp + 20 })));
  await f.settled('phone block applied');
  field.dispatch('keydown', { key: 'Enter' }); await answered(v, 2); assert.equal(field.value, 'keep me'); assert.match(v.card('mara').textContent, /Can't send/);
  f.intercept = null; f.messages.stop(); field.dispatch('keydown', { key: 'Enter' }); await answered(v, 3);
  assert.equal(field.value, 'keep me'); assert.match(v.card('mara').textContent, /Couldn't send/);
}));

test('initial-history-does-not-notify, outgoing-and-nonmessage-updates-do-not-notify', () => use(async (f) => {
  await f.receive('mara', 'initial history'); const v = await f.load(); await v.open('union'); assert.equal(v.cards().length, 0);
  await f.call('messages.send', { ref: await f.ref(names.mara), text: 'outgoing', quoteRef: '' }); await f.settled(); await v.poll();
  const original = f.h.search.transcript(await f.ref(names.mara), null).messages.find((m) => !m.outgoing);
  await f.receive('mara', '', { doc: { v: 1, kind: 'edit', timestamp: ++f.h.clock.now, targetTimestamp: Number(original.id.split(':').at(-1)), body: 'edited initial' } });
  await v.poll(); assert.equal(v.cards().length, 0, 'same message ref after edit is not a new arrival');
}));

test('failed-read-does-not-advance-baseline', () => use(async (f) => {
  const v = await f.load(); await v.open('union'); await f.receive('mara', 'retry this read');
  f.intercept = (ch, _p, next) => ch === 'messages.list' ? Promise.reject(new Error('controlled read failure')) : next();
  await v.poll(); assert.equal(v.cards().length, 0); f.intercept = null; await v.poll(); assert.equal(bodyOf(v.card('mara')), 'retry this read');
}));

test('overlapping-snapshots-do-not-cross-chats', () => use(async (f) => {
  const v = await f.load(); await v.open('union'); await f.receive('mara', 'only Mara'); await f.receive('dad', 'only Dad');
  let entered = false; const hold = gate();
  f.intercept = async (ch, _p, next) => { if (ch === 'messages.list' && !entered) { entered = true; hold.enter(); await hold.held; } return next(); };
  const poll = v.poll();
  try {
    await within(hold.entered, 'list fan-out held across navigation');
    const opens = v.calls.filter((c) => c.channel === 'messages.open').length; v.row(names.dad).click();
    assert.equal(v.calls.filter((c) => c.channel === 'messages.open').length, opens, 'next open waits for the held list batch');
  } finally { hold.release(); await poll; }
  await v.idle();
  assert.equal(bodyOf(v.card('mara')), 'only Mara'); assert.equal(v.card('dad'), null);
  assert.deepEqual(v.log('dad').children.map(textOf), ['only Dad']);
}));

test('arrival-scan-cost: launch and focus changes open no listed chat; an arrival reads only its own row (and the open chat)', () => use(async (f) => {
  const v = await f.load();
  const opened = (from = 0) => v.calls.filter((c) => c.channel === 'messages.open').slice(from).map((c) => JSON.parse(c.payload).chatRef);
  assert.ok(v.rows.children.length >= 5, 'several chats listed');
  assert.deepEqual(opened(), [], 'the launch baseline opens no chat');
  await v.open('union'); const union = v.row(names.union).dataset.ref, mara = v.row(names.mara).dataset.ref;
  let from = opened().length;
  v.setFocus(false); v.setFocus(true); await v.idle(); await v.poll();
  assert.deepEqual([...new Set(opened(from))].filter((r) => r !== union), [], 'a focus change reads no listed chat but the open one');
  from = opened().length;
  const card = await newest(f, v, 'mara', 'only this row is read');
  assert.equal(bodyOf(card), 'only this row is read');
  assert.deepEqual([...new Set(opened(from))].filter((r) => r !== union), [mara], 'the arrival scan opened only the chat whose activity moved');
}));

for (const count of [2, 3]) test(`arrival-scan-cost: ${count} nonempty columns stay idle without alternating cached chats, including while hidden`, () => use(async (f) => {
  const chats = ['mara', 'dad', 'jonas'].slice(0, count);
  for (const who of chats) await f.receive(who, `${who} initial history`);
  const v = await f.load(); await v.open(chats[0]); v.by('multi-toggle').click();
  for (const who of chats.slice(1)) await v.add(who);
  for (const who of chats) assert.equal(v.log(who).children.length, 1, 'each column has history to expose list fan-out');
  // Consume the mark-read row changes and let the active chat reclaim the single-chat cache once, then measure idle work.
  await v.poll(); await v.poll();
  const active = v.row(names[chats.at(-1)]).dataset.ref;
  let from = v.calls.length;
  for (let i = 0; i < 3; i++) await v.poll();
  const reads = () => v.calls.slice(from).filter((c) => c.channel === 'messages.open' || c.channel === 'messages.list');
  assert.deepEqual(reads().map((c) => [c.channel, JSON.parse(c.payload).chatRef]), Array.from({ length: 3 }, () => ['messages.open', active]),
    'only the active transcript checks its cached revision; no idle preview fetches or list batches');
  from = v.calls.length; v.setHidden(true); await v.idle();
  for (let i = 0; i < 3; i++) await v.poll();
  assert.deepEqual(reads(), [], 'hidden idle columns open no transcript and fetch no rows');
  assert.equal(v.cards().length, 0);
}));

for (const count of [201, 301]) test(`expiry backfill with ${count} messages preserves the frontier, including after its newest message expires`, () => use(async (f) => {
  const d = composeDisappearing(f), start = f.h.clock.now;
  try {
    // Imported history uses the production encrypted history/activity writers; the arrival that establishes the frontier
    // and the later foreground control both use real encrypted envelopes through messages.ts.
    await f.h.search.recordMessageHistory(Array.from({ length: count }, (_, i) => ({ conversationId: 'conv-alice', id: `toast-history-${i}`,
      at: start - (count - i) * 1000, outgoing: false, text: `history ${i}`, expiresAt: i === count - 101 ? start + 60_000 : null })));
    await f.h.chats.recordConversationActivity('conv-alice', { at: start, unreadCount: count, mentioned: false });
    await f.settled(`${count} history messages persisted`);
    const v = await f.load(); await v.open('union');
    await f.receive('mara', '', { doc: { v: 1, kind: 'text', timestamp: start + 1000, body: 'frontier message', expireTimerSeconds: 120 } });
    await v.poll(); assert.equal(bodyOf(v.card('mara')), 'frontier message'); v.card('mara').children[1].click();
    let window = await f.transcript(names.mara);
    assert.equal(window.length, 200); assert.equal(window[0].text, `history ${count - 199}`);
    assert.equal(f.h.chats.activity('conv-alice').unreadCount, count + 1);
    assert.ok(await d.advance(60_000) > 0, 'the production expiry callback ran');
    window = await f.transcript(names.mara);
    assert.equal(window[0].text, `history ${count - 200}`, 'older unseen history backfilled the 200-message window');
    assert.equal(f.h.chats.activity('conv-alice').unreadCount, count, 'expiry moved the production unread activity');
    await v.poll(); assert.equal(v.cards().length, 0, 'backfilled history is not a fresh arrival');
    assert.ok(await d.advance(60_000) > 0, 'the newest observed message expired on the next scheduled sweep');
    window = await f.transcript(names.mara);
    assert.equal(window.length, 200); assert.equal(window[0].text, `history ${count - 201}`);
    assert.equal(f.h.chats.activity('conv-alice').unreadCount, count - 1);
    await v.poll(); assert.equal(v.cards().length, 0, 'expiry of the frontier cannot move the arrival baseline backwards');
    await newest(f, v, 'mara', 'fresh after both sweeps');
    assert.equal(bodyOf(v.card('mara')), 'fresh after both sweeps', 'subsequent real receives still announce once');
  } finally { d.service.stop(); await within(d.service.settled(), 'toast expiry service drained', 60_000); }
}));

test('expiry backfill also consumes append identities outside the first observed window', () => use(async (f) => {
  const d = composeDisappearing(f), start = f.h.clock.now;
  try {
    await f.h.search.recordMessageHistory([
      ...Array.from({ length: 201 }, (_, i) => ({ conversationId: 'conv-alice', id: `window-${i}`, at: start - (201 - i) * 1000,
        outgoing: false, text: `window ${i}`, expiresAt: start + (i === 100 ? 60_000 : 120_000) })),
      { conversationId: 'conv-alice', id: 'backdated-history', at: start - 300_000, outgoing: false, text: 'already stored outside the window', expiresAt: null },
    ]);
    await f.h.chats.recordConversationActivity('conv-alice', { at: start, unreadCount: 202, mentioned: false });
    await f.settled('history with an out-of-window append persisted');
    const v = await f.load(); await v.open('union');
    await d.advance(60_000); await v.poll();
    const window = await f.transcript(names.mara);
    assert.equal(window.length, 200); assert.ok(window.every((m) => m.sequence < 202), 'the latest append identity is outside the baseline window');
    const open = await f.call('messages.open', { chatRef: await f.ref(names.mara), messageRef: '' });
    assert.equal(open.sequence, 202, 'the validated snapshot carries the whole-chat frontier');
    assert.equal(v.cards().length, 0);
    await d.advance(60_000); await v.poll();
    assert.deepEqual((await f.transcript(names.mara)).map((m) => m.text), ['already stored outside the window']);
    assert.equal(f.h.chats.activity('conv-alice').unreadCount, 1);
    assert.equal(v.cards().length, 0, 'an already-stored identity backfilling the window cannot be a fresh arrival');
    await newest(f, v, 'mara', 'only the new envelope'); assert.equal(bodyOf(v.card('mara')), 'only the new envelope');
  } finally { d.service.stop(); await within(d.service.settled(), 'out-of-window expiry service drained', 60_000); }
}));

test('removed-chat-and-unlink-clear-state', () => use(async (f) => {
  const v = await f.load(); await v.open('union'); await newest(f, v);
  await f.h.chats.removeLocal('conv-alice'); await f.settled('chat removed locally'); await v.poll();
  same(v.card('mara'), null, 'a removed chat drops its card');
  await newest(f, v, 'dad', 'clear on unlink');
  // Invalidate the encrypted linked context: the production chats boundary fails closed as it does during unlink.
  // This is not evidence of an OS/device revocation or the full wipe (covered by the unlink suite).
  await f.h.store().put('protocol', 'linked-device', null); await v.poll(); assert.equal(v.cards().length, 0);
}));

test('relisted-chat-arrival announces only the message that restores a locally deleted chat', () => use(async (f) => {
  await f.receive('mara', 'earlier history');
  const v = await f.load(); await v.open('union');
  await f.h.chats.removeLocal('conv-alice'); await f.settled('chat removed before its next incoming message'); await v.poll();
  assert.equal(v.row(names.mara), null, 'the production list no longer offers the deleted chat');
  await f.receive('mara', 'back in the list'); await v.poll();
  assert.ok(v.row(names.mara), 'new activity restores the production row');
  assert.deepEqual(titles(v), [names.mara]); assert.equal(bodyOf(v.card('mara')), 'back in the list');
  assert.deepEqual(select(v), [names.union], 'the new row does not select a column');
}));

// Accepted answers follow compose.js: sent=true is taken whatever its state. `queued` is AC6 (above); the production
// `held` answer (a verified contact's changed identity) is driven here. A `waiting` answer needs a peer device with no
// session and no fetchable bundle, which the receive that raised this toast has already paired; it is not driven here.
test('reply-accepted-states: a production held answer clears the field, keeps the card and says why, as the composer does', () => use(async (f) => {
  const v = await f.load(); await v.open('union');
  let answer;
  f.intercept = async (_ch, _p, next) => { const a = await next(); if (_ch === 'messages.send') answer = a; return a; };
  await newest(f, v, 'mara', 'verify then hold');
  const ref = await f.ref(names.mara), status = await f.call('safety.status', { ref });
  await f.call('safety.verify', { ref, digits: status.digits }); await f.settled('verified');
  const replacement = peerDevice({ aci: f.peer('mara').aci, registrationId: 9001 });
  await f.safety.changed(replacement.aci, replacement.identityKey); f.accounts.set(replacement.aci, [replacement]);
  const field = v.reply('mara', 'accepted held'); field.dispatch('keydown', { key: 'Enter' }); await answered(v); await f.settled('held reply retained');
  assert.deepEqual([answer.sent, answer.state], [true, 'held']);
  const card = v.card('mara'); assert.ok(card, 'a held reply keeps its card so the user learns it was not delivered');
  assert.deepEqual([card.dataset.state, field.value, card.children[3].hidden], ['held', '', false], 'taken: the field clears, the note shows');
  assert.equal(card.children[3].textContent, 'Not sent yet: the safety number with this contact changed. Review and accept it above the messages to send.');
  assert.equal((await f.transcript(names.mara)).filter((m) => m.outgoing && m.text === 'accepted held').length, 1);
  await v.advance(6000); same(v.card('mara'), null, 'the held card still expires on its own timer');
}));

test('row-preview-stays-draft-only: an arrival never writes message text into the chat list', () => use(async (f) => {
  const v = await f.load(); await v.open('union');
  await newest(f, v, 'mara', 'disappearing words');
  const preview = v.row(names.mara).children[1].children[1].children[0];
  assert.equal(preview.textContent, '', 'the row preview shows only a draft, so an expired or deleted message can never linger there');
  assert.equal(v.row(names.mara).dataset.preview, undefined);
}));

test('day-rollover reads no chat: the activity key is the opaque token, never the day-relative label', () => use(async (f) => {
  await f.receive('dad', 'dad initial history'); const v = await f.load(); await v.open('dad');
  await newest(f, v, 'mara', 'today'); v.card('mara').children[1].click(); await v.poll(); await v.poll();
  const labelBefore = v.row(names.mara).getAttribute('aria-label');
  const d = new Date(f.h.clock.now); f.h.clock.now = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 1).getTime();
  const dad = v.row(names.dad).dataset.ref, from = v.calls.length;
  await v.poll(); await v.poll();
  assert.notEqual(v.row(names.mara).getAttribute('aria-label'), labelBefore, 'the new day relabelled the row');
  const opened = v.calls.slice(from).filter((c) => c.channel === 'messages.open').map((c) => JSON.parse(c.payload).chatRef);
  assert.deepEqual([...new Set(opened)].filter((r) => r !== dad), [], 'midnight opens no listed chat but the active one');
  assert.equal(v.cards().length, 0);
}));

test('arrival-read-keeps-active-cache: reading another chat does not make the active transcript re-fetch its rows', () => use(async (f) => {
  for (const text of ['one', 'two', 'three']) await f.receive('dad', `dad ${text}`);
  const v = await f.load(); await v.open('dad'); await v.poll(); await v.poll();
  const from = v.calls.length;
  await newest(f, v, 'mara', 'only Mara is fetched'); await v.poll(); await v.poll();
  assert.equal(bodyOf(v.card('mara')), 'only Mara is fetched');
  assert.equal(v.calls.slice(from).filter((c) => c.channel === 'messages.list').length, 1, 'one row for Mara, none re-fetched for Dad');
}));

test('escape-already-handled and group placeholder', () => use(async (f) => {
  const v = await f.load(); await v.open('mara'); await newest(f, v, 'dad', 'for Escape');
  v.root.dispatch('keydown', { key: 'Escape', defaultPrevented: true });
  assert.ok(v.card('dad'), 'an Escape another surface consumed leaves the toast');
  v.root.dispatch('keydown', { key: 'Escape' }); same(v.card('dad'), null, 'an unhandled Escape removes it');
  assert.equal(v.row(names.union).dataset.kind, 'group');
  // The group row's toast, made by toasts.js's own arrival handler: only a direct chat is cut to a first name.
  v.by('toasts').dispatch('msgr:incoming', { detail: { ref: v.row(names.union).dataset.ref, messages: [{ text: 'group words' }] } });
  assert.equal(v.cards()[0].children[2].children[0].getAttribute('placeholder'), 'Reply to Tenants Union');
  await newest(f, v, 'dad', 'direct'); assert.equal(v.card('dad').children[2].children[0].getAttribute('placeholder'), 'Reply to Dad');
}));

test('inactive-column-arrival preserves anchored scroll on hand-back', () => use(async (f) => {
  for (let i = 0; i < 12; i++) await f.receive('mara', `earlier ${i}`);
  const v = await f.load(); await v.open('mara');
  const log = v.log('mara'); log.scrollTop = 80;
  await v.until(() => log.dataset.position === 'anchored', 'Mara scroll anchor measured');
  const before = log.scrollTop, kept = Array.from(log.children);
  v.by('multi-toggle').click(); await v.add('union'); await newest(f, v, 'mara', 'while inactive');
  assert.equal(v.log('mara').scrollTop, before); assert.equal(v.log('mara').children.length, 13);
  await v.activate('mara'); assert.equal(v.log('mara').scrollTop, before);
  for (const node of kept) assert.ok(v.log('mara').children.includes(node), 'existing bubbles kept');
}));

test('receipt, reaction, system row and failed decryption are not fresh incoming messages', () => use(async (f) => {
  const original = await f.receive('mara', 'baseline'); const v = await f.load(); await v.open('union');
  const timestamp = JSON.parse(original).timestamp, aci = f.peer('mara').aci;
  await f.receive('mara', '', { doc: { v: 1, kind: 'reaction', timestamp: ++f.h.clock.now, targetTimestamp: timestamp, targetAuthorAci: aci, emoji: '👍', remove: false } });
  await f.receive('mara', '', { doc: { v: 1, kind: 'receipt', type: 'delivery', timestamps: [timestamp] } });
  await f.h.search.recordMessageHistory([{ conversationId: 'conv-alice', id: 'system-timer:toast-test', at: ++f.h.clock.now,
    outgoing: false, text: '', expiresAt: null, system: 3600 }]);
  // Once Mara read a reply from here, her envelopes are SignalMessages, whose trailing bytes are the MAC: flipping one is a
  // deterministic decryption failure (a PreKeySignalMessage's trailing bytes are not).
  await f.call('messages.send', { ref: await f.ref(names.mara), text: 'ratchet forward', quoteRef: '' }); await f.settled('reply sent');
  assert.ok((await f.reads(f.peer('mara'))).some((d) => JSON.parse(d.text).body === 'ratchet forward'), 'Mara read the reply');
  const refused = f.messages.refusals();
  let form = '';
  const frame = JSON.parse(await f.frame(f.peer('mara'), { v: 1, kind: 'text', timestamp: ++f.h.clock.now, body: 'must not appear' }, { form: (t) => { form = t; } }));
  assert.equal(form, 'ciphertext');
  const bytes = Buffer.from(frame.content, 'base64'); bytes[bytes.length - 1] ^= 1; frame.content = bytes.toString('base64');
  await f.deliver([JSON.stringify(frame)]);
  const after = f.messages.refusals();
  assert.deepEqual(Object.keys(after).filter((k) => after[k] > refused[k]), ['decrypt'], 'the tampered envelope is refused as a decryption failure');
  await v.poll(); assert.equal(v.cards().length, 0);
  await newest(f, v, 'mara', 'only this arrival'); assert.equal(bodyOf(v.card('mara')), 'only this arrival');
}));

test('toast markup, source discipline and tokens preserve renderer isolation', async () => {
  const root = new URL('../', import.meta.url), read = (p) => readFile(new URL(p, root), 'utf8');
  const html = await read('src/renderer/index.html'), js = await read('src/renderer/toasts.js'), css = await read('src/renderer/toasts.css'), tokens = await read('src/renderer/tokens.css');
  assert.match(html, /id="toasts" role="region" aria-label="Notifications"/); assert.match(html, /<script src="\.\/toasts.js" defer><\/script>/);
  assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML|\bfetch\s*\(|XMLHttpRequest|WebSocket|localStorage|sessionStorage|new Notification|console\./);
  assert.doesNotMatch(js, /window\.[a-zA-Z_$]+\s*=/);
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(/i);
  for (const [, token] of css.matchAll(/var\((--[a-z0-9-]+)\)/g)) assert.ok(tokens.includes(`${token}:`), token);
  assert.match(css, /prefers-reduced-motion: reduce/);
});
