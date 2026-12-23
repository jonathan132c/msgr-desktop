// MSGR-14.4-DESKTOP quoted replies through the PRODUCTION main-process path: the dispatcher, messages-boundary.ts /
// search-boundary.ts, messages.ts, search.ts, quotes.ts over the real encrypted store (fixtures/messages/harness.mjs), Alice's
// and Bob's devices real libsignal (fixtures/messages/peers.mjs). AC1: a send carries the protocol-valid quote (taken from the
// history, never the renderer) to every peer device AND the phone's sentSync; a forged, foreign or gone quoteRef is refused
// whole with nothing written or sent. AC2: a quote is a REFERENCE (no snapshot): an explicitly DELETED original and a
// timer-EXPIRED one (two separate regressions) never reappear through a quote, neither in any messages.list answer nor at
// rest (decrypted history records + the whole-data-dir byte scan); a VIEW-ONCE original (fixtures/attachments/harness.mjs:
// the production attachment receive path) is never quotable nor shown through a quote, live or consumed; group attribution
// names the QUOTED author (the composer chip's side: test/quote-ui.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { aliceConversation, canonical } from './fixtures/account-sync/phone.mjs';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { attachmentsFixture } from './fixtures/attachments/harness.mjs';
import { alice, bob, extraMemberAcis, groupId, messagesFixture } from './fixtures/messages/harness.mjs';
import { messageFrame, textDoc } from './fixtures/messages/peers.mjs';
import { createQuoteAuthors, parseMessageId, quoteOf } from '../dist/main/quotes.js';
import { historyRecordId, manifestRecordId, searchNamespace } from '../dist/main/search.js';
import { searchBoundary } from '../dist/main/search-boundary.js';
import { linkedStateRecordId, readApplied, syncNamespace } from '../dist/main/sync.js';
import { consumedNames, consumerMutations, upstreamMutations } from '../scripts/quote-contract-receipts.mjs';

const ALICE = 'Alice Liddell', GROUP = 'Book club', SELF = 'Note to Self';
const send = (f, ref, text, quoteRef) => f.call('messages.send', { ref, text, quoteRef });
/** Every decrypted message-history record of the store (the on-device history and its quote references), as one JSON text. */
function history(f) {
  const store = f.h.store(), manifest = store.get(searchNamespace, manifestRecordId) ?? { conversations: [] };
  return JSON.stringify(manifest.conversations.flatMap((c, n) => Array.from({ length: c.segments }, (_, s) => store.get(searchNamespace, historyRecordId(n, s)))));
}
const docsFor = async (f, device) => (await f.reads(device)).map((d) => JSON.parse(d.text)).filter((d) => d.kind === 'text');
/** Alice (device 1) sends `docs` (her texts) to this computer, each in its own frame. */
async function fromAlice(f, ...docs) { const a1 = f.device(alice, 1); await f.pairWith(a1); for (const d of docs) await f.deliver([await f.frame(a1, d)]); }

test('AC1 a reply sends the protocol-valid quote: each of Alice\'s devices decrypts the published shape, the phone\'s sentSync carries the same quote', async () => {
  const f = await messagesFixture();
  try {
    const T0 = f.h.clock.now - 60_000;
    await fromAlice(f, textDoc(T0, 'Did the draft agreement come through?'));
    const [original] = await f.transcript(ALICE);
    for (const d of [1, 2]) await f.reads(f.device(alice, d)).catch(() => []);
    await f.h.phoneReads();
    const sent = await send(f, await f.ref(ALICE), 'Yes, reading it now.', original.messageRef);
    await f.settled('reply sent');
    assert.deepEqual([sent.sent, sent.state], [true, 'queued']);
    const quote = { timestamp: T0, authorAci: alice, text: 'Did the draft agreement come through?' };
    for (const n of [1, 2]) {
      const texts = (await f.reads(f.device(alice, n))).filter((d) => JSON.parse(d.text).kind === 'text');
      assert.equal(texts.length, 1, `Alice device ${n} got the reply once`);
      // The message's own stamp (unique per outgoing document, after the delivery receipt this computer sent first).
      const T = JSON.parse(texts[0].text).timestamp;
      const doc = { v: 1, kind: 'text', timestamp: T, body: 'Yes, reading it now.', expireTimerSeconds: 3600, quote };
      assert.equal(texts[0].text, canonical(doc), `Alice device ${n} decrypts the canonical quoted text`);
    }
    const synced = (await f.h.phoneReads()).map((t) => JSON.parse(t)).filter((d) => d.kind === 'sentSync');
    assert.deepEqual(synced.map((d) => d.content.quote), [quote], 'the sentSync carries the very same quote');
    const reply = (await f.transcript(ALICE)).find((r) => r.messageRef === sent.messageRef);
    assert.deepEqual([reply.quoteState, reply.quoteSender, reply.quoteText, reply.quoteRef], ['available', ALICE, quote.text, original.messageRef]);
  } finally { await f.cleanup(); }
});

test('AC1 quoting this account\'s own message: the wire names this account\'s aci, the row says "You"', async () => {
  const f = await messagesFixture();
  try {
    const ref = await f.ref(ALICE), first = await send(f, ref, 'own words first', '');
    await f.settled('first');
    for (const d of [1, 2]) await f.reads(f.device(alice, d));
    const second = await send(f, ref, 'and a follow up', first.messageRef);
    await f.settled('second');
    const [doc] = await docsFor(f, f.device(alice, 1));
    assert.deepEqual(doc.quote, { timestamp: doc.quote.timestamp, authorAci: f.h.ctx.aci, text: 'own words first' });
    const row = (await f.transcript(ALICE)).find((r) => r.messageRef === second.messageRef);
    assert.deepEqual([row.quoteState, row.quoteSender, row.quoteText], ['available', 'You', 'own words first']);
  } finally { await f.cleanup(); }
});

test('AC1 failure: an unknown, malformed, other-chat or deleted quoteRef refuses the whole send; nothing is written, sealed or sent', async () => {
  const f = await messagesFixture();
  try {
    const T0 = f.h.clock.now - 60_000;
    await fromAlice(f, textDoc(T0, 'soon to be deleted'));
    const [gone] = await f.transcript(ALICE);
    await f.h.search.deleteMessage(aliceConversation, `${alice}:${T0}`);
    const elsewhere = await send(f, await f.ref(SELF), 'a note', '');
    await f.settled('setup');
    const ref = await f.ref(ALICE), before = { requests: f.h.requests.length, puts: f.h.puts.length, rows: (await f.transcript(ALICE)).length };
    for (const quoteRef of ['f'.repeat(32), 'not-a-ref', elsewhere.messageRef, gone.messageRef]) {
      await assert.rejects(send(f, ref, 'quoting nothing real', quoteRef), /capability refused/, quoteRef);
    }
    await f.settled('refused');
    assert.deepEqual([f.h.requests.length, f.h.puts.length, (await f.transcript(ALICE)).length], [before.requests, before.puts, before.rows], 'no request, store write or row');
  } finally { await f.cleanup(); }
});

test('AC2 a received quote is stored as a REFERENCE only: the sender\'s repeated text is never kept, the row shows the live original', async () => {
  const f = await messagesFixture();
  try {
    const mine = await send(f, await f.ref(ALICE), 'the real original', '');
    await f.settled('sent');
    const own = (await f.transcript(ALICE))[0], T = f.h.clock.now + 1000;
    const stamp = Number(JSON.parse(history(f)).flatMap((s) => s.messages).find((m) => m.text === 'the real original').id.split(':')[1]);
    // Alice read our text (her session to us is the one we started), then replies quoting it with a forged repeated text.
    const a1 = f.device(alice, 1); await f.reads(a1);
    await f.deliver([await f.frame(a1, textDoc(T, 'replying', { quote: { timestamp: stamp, authorAci: f.h.ctx.aci, text: 'canary-forged-quote-text' } }))]);
    const reply = (await f.transcript(ALICE)).find((r) => r.text === 'replying');
    assert.deepEqual([reply.quoteState, reply.quoteSender, reply.quoteText, reply.quoteRef], ['available', 'You', 'the real original', mine.messageRef]);
    assert.equal(own.messageRef, mine.messageRef);
    const records = history(f);
    assert.equal(records.includes('canary-forged-quote-text'), false, 'the repeated quote text is not in any history record');
    assert.match(records, new RegExp(`"quote":"${f.h.ctx.aci}:${stamp}"`), 'only the quoted id is stored');
    // Structural guarantee: no stored quote holds text (view-once originals: the VIEW-ONCE regression below).
    for (const m of JSON.parse(records).flatMap((s) => s.messages)) if (m.quote !== undefined) assert.equal(typeof m.quote, 'string');
    // The pin goes red against a WRONG implementation, not only an absent one: a snapshot-persisting writer (the quoted text
    // stored with the reply, here through the same production writer) is caught by exactly the assertion above.
    await f.h.search.recordMessageHistory([{ conversationId: aliceConversation, id: `${alice}:${T + 5}`, at: T + 5, outgoing: false, text: 'mutant', expiresAt: null,
      quote: 'canary-forged-quote-text' }]);
    assert.equal(history(f).includes('canary-forged-quote-text'), true, 'mutation canary: a stored snapshot would be found');
  } finally { await f.cleanup(); }
});

test('AC2 regression (explicit DELETE): a deleted original never reappears through the quote: placeholder, no text in any answer, none at rest', async () => {
  const f = await messagesFixture();
  try {
    const T0 = f.h.clock.now - 60_000, secret = 'canary-deleted-original';
    await fromAlice(f, textDoc(T0, secret), textDoc(T0 + 1, 'about that', { quote: { timestamp: T0, authorAci: alice, text: secret } }));
    const chatRef = await f.ref(ALICE), before = await f.call('messages.open', { chatRef, messageRef: '' });
    assert.equal((await f.transcript(ALICE)).find((r) => r.text === 'about that').quoteState, 'available');
    assert.equal(await f.h.search.deleteMessage(aliceConversation, `${alice}:${T0}`), true, 'the production delete tombstoned it');
    const after = await f.call('messages.open', { chatRef, messageRef: '' });
    assert.notEqual(after.revision, before.revision, 'the revision moved, so an open transcript repaints the quoting row');
    const rows = await f.transcript(ALICE), reply = rows.find((r) => r.text === 'about that');
    assert.deepEqual([reply.quoteState, reply.quoteSender, reply.quoteText, reply.quoteRef], ['unavailable', '', '', '']);
    assert.equal(f.responses.slice(-rows.length - 1).join('\n').includes(secret), false, 'no messages.open / messages.list answer carries the deleted text');
    assert.equal(history(f).includes(secret), false, 'no decrypted history record holds it');
    assert.deepEqual(await scanForSecrets(f.h.linked.s.dir, [secret]), [], 'no byte of it anywhere in the data dir');
  } finally { await f.cleanup(); }
});

test('AC2 regression (timer EXPIRY, not a delete): a disappeared original is unavailable at once, pruned from rest, and the quote reference never outlives the quoting message', async () => {
  const f = await messagesFixture();
  try {
    const T0 = f.h.clock.now - 1000, secret = 'canary-expired-original';
    // The original disappears 60 s after receipt; the reply keeps the chat's 1 h timer.
    await fromAlice(f, textDoc(T0, secret, { expireTimerSeconds: 60 }), textDoc(T0 + 1, 'about that', { quote: { timestamp: T0, authorAci: alice, text: secret } }));
    assert.equal((await f.transcript(ALICE)).find((r) => r.text === 'about that').quoteState, 'available');
    f.h.clock.now += 61_000;
    // Read-time exclusion: before any sweep ran, the passed timer already hides the original from the quote.
    const reply = (await f.transcript(ALICE)).find((r) => r.text === 'about that');
    assert.deepEqual([reply.quoteState, reply.quoteText], ['unavailable', '']);
    assert.ok(history(f).includes(secret), 'not yet swept: only the read path excluded it');
    assert.equal(await f.h.search.pruneExpired(), 1, 'the production sweep (expiry) removed the original only');
    assert.equal(history(f).includes(secret), false);
    assert.deepEqual(await scanForSecrets(f.h.linked.s.dir, [secret]), []);
    // The quoting message's own timer passes: its slot (and the reference in it) goes with it.
    f.h.clock.now += 3_600_000;
    assert.equal(await f.h.search.pruneExpired(), 1);
    assert.deepEqual(await f.transcript(ALICE), []);
    assert.equal(history(f).includes('"quote"'), false, 'no quote reference outlives the quoting message');
  } finally { await f.cleanup(); }
});

test('AC2 regression (VIEW-ONCE original): never quotable and never shown through a quote, live or consumed: placeholder, refused as a quoteRef, no snapshot', async () => {
  const a = await attachmentsFixture();
  try {
    const f = a.f, a1 = f.device(alice, 1), T = a.h.clock.now - 60_000, caption = 'canary-view-once-caption';
    await f.pairWith(a1);
    // Alice's view-once photo (the published attachment document, viewOnce: true, captioned), then a text quoting it with the
    // caption repeated (as a producer writes a quote); plus an ORDINARY text and its quote as the control.
    const once = a.peerUpload(Buffer.from('view once photo bytes'), { timestamp: T, fileName: 'photo.jpg', contentType: 'image/jpeg' });
    once.attachments[0].viewOnce = true; once.body = caption;
    await f.deliver([await f.frame(a1, once)]);
    await f.deliver([await f.frame(a1, textDoc(T + 1, 'about the photo', { quote: { timestamp: T, authorAci: alice, text: caption } }))]);
    await f.deliver([await f.frame(a1, textDoc(T + 2, 'plain words'))]);
    await f.deliver([await f.frame(a1, textDoc(T + 3, 'about the words', { quote: { timestamp: T + 2, authorAci: alice, text: 'plain words' } }))]);
    await a.settled('received');
    let rows = await a.transcript(ALICE);
    const by = (text) => rows.find((r) => r.text === text);
    assert.deepEqual([by(caption).kind, by(caption).quotable, by('plain words').quotable], ['viewOnce', false, true]); // MSGR-14.14-DESKTOP: a view-once row is its own kind (was `attachment`)
    assert.deepEqual([by('about the words').quoteState, by('about the words').quoteText], ['available', 'plain words'], 'control: a live ordinary original resolves');
    const reply = by('about the photo');
    assert.deepEqual([reply.quoteState, reply.quoteSender, reply.quoteText, reply.quoteRef], ['unavailable', '', '', ''], 'the LIVE view-once original is not shown through the quote');
    assert.equal(JSON.stringify(reply).includes(caption), false);
    // Quoting it from here is refused whole: nothing written, sealed or sent.
    const before = { requests: a.h.requests.length, puts: a.h.puts.length, rows: rows.length };
    await assert.rejects(a.call('messages.send', { ref: await f.ref(ALICE), text: 'quoting the photo', quoteRef: by(caption).messageRef }), /capability refused/);
    await a.settled('refused');
    assert.deepEqual([a.h.requests.length, a.h.puts.length, (await a.transcript(ALICE)).length], [before.requests, before.puts, before.rows], 'no request, store write or row');
    // At rest the quote is the id only; the caption lives once, in the view-once message's own (marked) slot.
    const slots = JSON.parse(history(f)).flatMap((s) => s.messages);
    assert.equal(slots.find((m) => m.text === 'about the photo').quote, `${alice}:${T}`);
    assert.equal(slots.find((m) => m.text === caption).viewOnce, true);
    assert.equal(history(f).split(caption).length - 1, 1, 'no quote snapshot of the caption');
    // Consumed (MSGR-14.14-DESKTOP will tombstone it through this same production delete): still unavailable, gone at rest.
    assert.equal(await a.h.search.deleteMessage(aliceConversation, `${alice}:${T}`), true);
    rows = await a.transcript(ALICE);
    assert.deepEqual([by('about the photo').quoteState, by('about the photo').quoteText], ['unavailable', '']);
    assert.equal(history(f).includes(caption), false);
    assert.deepEqual(await scanForSecrets(a.h.linked.s.dir, [caption]), [], 'no byte of the caption anywhere in the data dir');
  } finally { await a.cleanup(); }
});

test('AC2 group attribution: the quote names the QUOTED member, never the replier; a quoted author who left the group is never named', async () => {
  const f = await messagesFixture({ extraMembers: 1 });
  try {
    const [x] = extraMemberAcis(1), b = f.device(bob), xd = f.device(x), T0 = f.h.clock.now - 60_000;
    // This computer writes to the group first: its sender key reaches Bob and X 1:1 (the sessions each member then answers on;
    // the fixture's one published prekey upload serves one first contact only), then each member hands off its own key.
    await send(f, await f.ref(GROUP), 'hello group', ''); await f.settled('group hello');
    for (const d of [b, xd]) { await f.groupReads(d); await f.deliver([await f.frame(d, await d.distribution(groupId))]); }
    const group = async (d, doc) => f.deliver([messageFrame({ type: 'ciphertext', sourceAci: d.aci, sourceDeviceId: 1, timestamp: doc.timestamp, groupId, content: await d.groupSeal(groupId, doc) })]);
    await group(b, textDoc(T0, 'bob asks'));
    await group(xd, textDoc(T0 + 1, 'x answers bob', { quote: { timestamp: T0, authorAci: bob, text: 'bob asks' } }));
    await group(b, textDoc(T0 + 2, 'bob answers x', { quote: { timestamp: T0 + 1, authorAci: x, text: 'x answers bob' } }));
    // The phone's synced contact for Bob carries his username (the snapshot's name source for a member without a listed direct chat).
    const synced = readApplied(f.h.store()), bobName = 'bob.42';
    assert.equal(f.h.chats.members().find((m) => m.row.kind === 'direct' && m.aci === bob)?.row.title || '', '', 'no titled direct chat names Bob here');
    const applied = { ...synced, contacts: synced.contacts.some((c) => c.aci === bob) ? synced.contacts.map((c) => (c.aci === bob ? { ...c, username: bobName } : c))
      : [...synced.contacts, { ...synced.contacts[0], aci: bob, username: bobName }] };
    await f.h.store().put(syncNamespace, linkedStateRecordId, applied);
    let rows = await f.transcript(GROUP);
    const by = (text) => rows.find((r) => r.text === text);
    assert.deepEqual(rows.map((r) => r.text).filter((t) => t !== 'hello group'), ['bob asks', 'x answers bob', 'bob answers x'], JSON.stringify(f.messages.refusals()));
    assert.deepEqual([by('x answers bob').quoteState, by('x answers bob').quoteSender], ['available', bobName], 'X quoted Bob: named Bob, not X');
    assert.deepEqual([by('bob answers x').quoteState, by('bob answers x').quoteSender], ['available', 'Someone'], 'Bob quoted X (no synced name): never Bob\'s name');
    // The chat list is rebuilt by members() (a full readApplied + row rebuild), and messages.open runs authors() every second:
    // one window of N member rows reads it at most ONCE per authors() / views() call, never once per row.
    let calls = 0;
    const spied = createQuoteAuthors({ own: () => f.h.ctx.aci, store: () => f.h.store(), members: () => { calls += 1; return f.h.chats.members(); } });
    const groupChat = f.h.chats.members().find((m) => m.row.kind === 'group');
    const ids = Array.from({ length: 40 }, (_, i) => `${i % 2 ? x : bob}:${T0 + i}`);
    assert.deepEqual(spied.authors(groupChat, ids), ids.map((_, i) => (i % 2 ? 'Someone' : bobName)));
    assert.ok(calls <= 1, `authors(): members() read ${calls} times for one window`);
    calls = 0;
    const quoted = ids.map((id) => ({ id, messageRef: 'b'.repeat(32), text: 'q' }));
    assert.deepEqual(spied.views(groupChat, quoted).map((v) => v.quoteSender), ids.map((_, i) => (i % 2 ? 'Someone' : bobName)));
    assert.ok(calls <= 1, `views(): members() read ${calls} times for one window`);
    // X leaves the group (a later sync): the quote of X's message is no longer attributable, so it is never named.
    await f.h.store().put(syncNamespace, linkedStateRecordId, { ...applied, groups: applied.groups.map((g) => (g.groupId === groupId ? { ...g, members: g.members.filter((m) => m.aci !== x) } : g)) });
    rows = await f.transcript(GROUP);
    assert.deepEqual([by('bob answers x').quoteState, by('bob answers x').quoteSender, by('bob answers x').quoteText], ['unavailable', '', '']);
    assert.equal(by('x answers bob').quoteSender, bobName);
  } finally { await f.cleanup(); }
});

test('AC1 a group reply carries the quote inside the one sender-key text', async () => {
  const f = await messagesFixture();
  try {
    const b = f.device(bob), T0 = f.h.clock.now - 60_000;
    await f.pairWith(b); await f.deliver([await f.frame(b, await b.distribution(groupId))]);
    await f.deliver([messageFrame({ type: 'ciphertext', sourceAci: bob, sourceDeviceId: 1, timestamp: T0, groupId, content: await b.groupSeal(groupId, textDoc(T0, 'group question')) })]);
    const [question] = await f.transcript(GROUP);
    const sent = await send(f, await f.ref(GROUP), 'group answer', question.messageRef);
    await f.settled('group reply');
    assert.equal(sent.state, 'queued');
    const { texts } = await f.groupReads(b);
    assert.deepEqual(texts.map((t) => JSON.parse(t).quote), [{ timestamp: T0, authorAci: bob, text: 'group question' }]);
  } finally { await f.cleanup(); }
});

test('MSGR-11.89 N2 one messages.open builds the chat list ONCE (its row, the quote views and the senders together), answering exactly as before', async () => {
  const f = await messagesFixture();
  try {
    const b = f.device(bob), T0 = f.h.clock.now - 60_000;
    await f.pairWith(b); await f.deliver([await f.frame(b, await b.distribution(groupId))]);
    await f.deliver([messageFrame({ type: 'ciphertext', sourceAci: bob, sourceDeviceId: 1, timestamp: T0, groupId, content: await b.groupSeal(groupId, textDoc(T0, 'group question')) })]);
    const [question] = await f.transcript(GROUP);
    await send(f, await f.ref(GROUP), 'group answer', question.messageRef); await f.settled('group reply');
    await fromAlice(f, textDoc(T0 + 1, 'a direct text, quoting nothing'));
    // Every chat-list build is counted: chats.ts rows() and members() (each a full readApplied + row rebuild) and the quote
    // attribution's own members() port (quotes.ts readTitles), all over the production search-boundary.ts handler.
    let builds = 0;
    const counted = (read) => () => { builds += 1; return read(); };
    const chats = Object.freeze({ ...f.h.chats, rows: counted(() => f.h.chats.rows()), members: counted(() => f.h.chats.members()) });
    const quotes = createQuoteAuthors({ own: () => f.h.ctx.aci, store: () => f.h.store(), members: counted(() => f.h.chats.members()) });
    const spied = searchBoundary(() => f.h.search, () => chats, () => f.h.clock.now, () => f.receipts, () => null, () => quotes, () => f.h.ctx.aci);
    for (const name of [GROUP, ALICE, SELF]) {
      const chatRef = await f.ref(name), expected = await f.call('messages.open', { chatRef, messageRef: '' });
      const rows = []; for (let index = 0; index < expected.count; index++) rows.push(await f.call('messages.list', { index }));
      builds = 0;
      const answer = spied['messages.open']({ chatRef, messageRef: '' });
      assert.equal(builds, 1, `${name}: one messages.open built the chat list ${builds} times`);
      assert.deepEqual(answer, expected, `${name}: same found / count / focus / revision`);
      assert.deepEqual(rows.map((_, index) => spied['messages.list']({ index })), rows, `${name}: same rows (quote views, senders, reactable)`);
    }
    const groupRef = await f.ref(GROUP);
    const group = Array.from({ length: spied['messages.open']({ chatRef: groupRef, messageRef: '' }).count }, (_, index) => spied['messages.list']({ index }));
    assert.deepEqual(group.filter((r) => r.quoteState !== '').map((r) => [r.text, r.quoteState, r.quoteText]), [['group answer', 'available', 'group question']], 'the group window does quote');
  } finally { await f.cleanup(); }
});

test('quotes.ts policy: only a live original with a message id makes a quote; anything else is refused, never guessed', () => {
  const live = { messageRef: 'a'.repeat(32), id: `${alice}:1800000000000`, at: 1, text: 'hi', outgoing: false, quote: null };
  assert.deepEqual(quoteOf(live), { timestamp: 1800000000000, authorAci: alice, text: 'hi' });
  for (const bad of [null, { ...live, id: 'x1' }, { ...live, id: `${alice}:` }, { ...live, id: '5C1D7C4E-2B7A-4F1E-9A43-3C0B6A1D8E21:1' }, { ...live, id: `${alice}:1.5` }, { ...live, text: 'x'.repeat(4097) }]) {
    assert.throws(() => quoteOf(bad), /quote refused/, JSON.stringify(bad)?.slice(0, 60));
  }
  assert.deepEqual(parseMessageId(`${bob}:42`), { authorAci: bob, timestamp: 42 });
  assert.equal(parseMessageId('conv-alice:42'), null);
});

test('the retained quote receipts were produced for THIS proposal, all pass and retain no host path', async () => {
  const read = (p) => readFile(new URL(`../${p}`, import.meta.url), 'utf8');
  const [proposal, raw] = await Promise.all([read('contracts/msgr-14-4-desktop.yaml'), read('test/fixtures/contracts/quote-receipts.json')]);
  const receipts = JSON.parse(raw);
  assert.equal(receipts.ticket, 'MSGR-14.4-DESKTOP');
  assert.equal(receipts.consumerProposal.sha256, createHash('sha256').update(proposal).digest('hex'), 'a proposal change needs a fresh `npm run contract:quote-receipts`');
  assert.deepEqual(receipts.assignedNames, { exposes: [], dependsOn: [...consumedNames] });
  assert.equal(receipts.allPass, true);
  assert.equal(receipts.scenarios.length, 2 + upstreamMutations.length + consumerMutations.length);
  assert.deepEqual(receipts.scenarios.map((s) => s.exit), receipts.scenarios.map((s) => s.expectedExit));
  assert.deepEqual([receipts.scenarios[0].exit, receipts.scenarios[0].producer.key], [0, 'MSGR-7.5-IOS']);
  assert.equal(receipts.scenarios.at(-1).countsAsEvidence, false, 'the no-op run is retained, never counted');
  assert.doesNotMatch(raw, /\/Users\/|\/home\/|\/tmp\/|[A-Z]:\\\\/);
});
