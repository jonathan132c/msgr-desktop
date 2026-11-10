// MSGR-14.16-DESKTOP AC1 / AC2 end to end through the PRODUCTION main-process path: the dispatcher, link-preview-boundary.ts,
// link-preview.ts, messages.ts, search.ts over the real encrypted store and the real outbox / delivery session
// (fixtures/messages/harness.mjs `previews`), Alice's devices and the phone real libsignal. Only the page fetch and the worker
// parse are the scenario's seams (their own suites: link-preview-fetch.test.mjs); the synced "Generate link previews" switch
// arrives as the phone's privacySync. AC1: the sender builds the card and it leaves only inside the sealed text (each Alice
// device decrypts the canonical document once, the phone's sentSync carries it); a receiving computer renders the stored card
// and contacts nothing but the relay. AC2: off / failed / a group send go plain and never block the text; nothing leaks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { canonical, events } from './fixtures/account-sync/phone.mjs';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';
import { textDoc } from './fixtures/messages/peers.mjs';

const ALICE = 'Alice Liddell', GROUP = 'Book club';
const URL1 = 'https://news.example/a?b=1', TEXT = `Read this: ${URL1}`;
const TITLE = 'canary-preview-title', DESCRIPTION = 'canary-preview-description';
/** The scenario's seams: every page fetch recorded; `fail` makes the next fetch refuse (as a private target would). */
function seams() {
  const fetched = [];
  let fail = false;
  return { fetched, failNext: () => { fail = true; },
    previews: { fetchPage: async (url) => { fetched.push(url); if (fail) { fail = false; throw new Error('preview refused'); } return Buffer.from(`<title>${TITLE}</title>`); },
      parse: async () => ({ title: ` ${TITLE}​ `, description: DESCRIPTION }) } };
}
async function fixture({ on = true } = {}) {
  const s = seams(), f = await messagesFixture({ previews: s.previews });
  if (on) { await f.h.phoneSends([events.privacySync(f.h.clock.now + 1, { linkPreviews: true })]); await f.settled('link previews on'); }
  return { f, s };
}
const textsFor = async (f, device) => (await f.reads(device)).map((d) => d.text).filter((t) => JSON.parse(t).kind === 'text');
/** As in the explicit production composer action, persist the authoritative draft before asking to generate. */
async function generate(f, ref, text = TEXT) {
  assert.equal((await f.call('drafts.set', { ref, text })).saved, true);
  return f.call('preview.generate', { ref, text });
}

test('AC1 off by default (the synced switch is off in the phone\'s state): Generate preview answers off and fetches nothing', async () => {
  const { f, s } = await fixture({ on: false });
  try {
    assert.deepEqual(await generate(f, await f.ref(ALICE)), { schemaVersion: 1, state: 'off', title: '', description: '' });
    assert.deepEqual(s.fetched, []);
  } finally { await f.cleanup(); }
});

test('AC1 the sender builds the card; each Alice device decrypts the canonical text WITH it once; the phone\'s sentSync carries it', async () => {
  const { f, s } = await fixture();
  try {
    const ref = await f.ref(ALICE);
    for (const d of [1, 2]) await f.reads(f.device(alice, d)).catch(() => []);
    await f.h.phoneReads();
    assert.deepEqual(await generate(f, ref), { schemaVersion: 1, state: 'ready', title: TITLE, description: DESCRIPTION });
    assert.deepEqual(s.fetched, [URL1], 'one fetch, of the draft\'s first https link');
    const sent = await f.call('messages.send', { ref, text: TEXT, quoteRef: '' });
    await f.settled('sent with a card');
    const card = { url: URL1, title: TITLE, description: DESCRIPTION };
    for (const n of [1, 2]) {
      const texts = await textsFor(f, f.device(alice, n));
      assert.equal(texts.length, 1, `Alice device ${n} got it once`);
      const T = JSON.parse(texts[0]).timestamp;
      assert.equal(texts[0], canonical({ v: 1, kind: 'text', timestamp: T, body: TEXT, expireTimerSeconds: 3600, linkPreview: card }), `device ${n}: the published shape`);
    }
    const synced = (await f.h.phoneReads()).map((t) => JSON.parse(t)).filter((d) => d.kind === 'sentSync');
    assert.deepEqual(synced.map((d) => d.content.linkPreview), [card], 'the phone\'s own copy carries the same card');
    const chatRef = ref, shown = await f.call('preview.card', { chatRef, messageRef: sent.messageRef });
    assert.deepEqual(shown, { schemaVersion: 1, state: 'card', title: TITLE, description: DESCRIPTION, index: 0 }, 'the sent row shows its stored card');
    assert.equal(s.fetched.length, 1, 'rendering the card fetched nothing');
  } finally { await f.cleanup(); }
});

test('AC1 a card rides only while its link is still the text\'s first https link; a changed draft sends plain', async () => {
  const { f } = await fixture();
  try {
    const ref = await f.ref(ALICE);
    await generate(f, ref);
    await f.call('messages.send', { ref, text: 'changed my mind: https://other.example/', quoteRef: '' });
    await f.settled('sent');
    const [text] = await textsFor(f, f.device(alice, 1));
    assert.equal(JSON.parse(text).linkPreview, undefined);
  } finally { await f.cleanup(); }
});

test('AC2 a refused / failed preview never blocks the send: the text leaves byte-identical to a card-less text', async () => {
  const { f, s } = await fixture();
  try {
    const ref = await f.ref(ALICE);
    s.failNext();
    assert.deepEqual(await generate(f, ref), { schemaVersion: 1, state: 'failed', title: '', description: '' });
    const sent = await f.call('messages.send', { ref, text: TEXT, quoteRef: '' });
    await f.settled('sent plain');
    assert.deepEqual([sent.sent, sent.state], [true, 'queued']);
    const [text] = await textsFor(f, f.device(alice, 1)), T = JSON.parse(text).timestamp;
    assert.equal(text, canonical({ v: 1, kind: 'text', timestamp: T, body: TEXT, expireTimerSeconds: 3600 }), 'the pre-5.13 bytes');
    assert.equal((await f.call('preview.card', { chatRef: ref, messageRef: sent.messageRef })).state, 'none');
  } finally { await f.cleanup(); }
});

test('AC1 a group gets no card (the published rule): Generate preview answers none and fetches nothing', async () => {
  const { f, s } = await fixture();
  try {
    assert.equal((await generate(f, await f.ref(GROUP))).state, 'none');
    assert.deepEqual(s.fetched, []);
  } finally { await f.cleanup(); }
});

test('AC1 receive: a peer\'s card is stored sanitized and shown from storage; the receiver contacts only the relay, never the linked site', async () => {
  const { f, s } = await fixture({ on: false });
  try {
    const a1 = f.device(alice, 1); await f.pairWith(a1);
    const T = f.h.clock.now - 1000, before = f.h.requests.length;
    await f.deliver([await f.frame(a1, textDoc(T, TEXT, { linkPreview: { url: URL1, title: `${TITLE}‮\u0007`, description: DESCRIPTION } })),
      await f.frame(a1, textDoc(T + 1, TEXT, { linkPreview: { title: 'Bait', url: 'https://elsewhere.example/' } }))]);
    const rows = await f.transcript(ALICE), chatRef = await f.ref(ALICE);
    const [good, bait] = [rows.find((r) => r.text === TEXT && r.messageRef), rows.filter((r) => r.text === TEXT)[1]];
    assert.deepEqual(await f.call('preview.card', { chatRef, messageRef: good.messageRef }), { schemaVersion: 1, state: 'card', title: TITLE, description: DESCRIPTION, index: 0 });
    assert.equal((await f.call('preview.card', { chatRef, messageRef: bait.messageRef })).state, 'none', 'a card naming a link the body lacks is dropped, the text kept');
    assert.deepEqual(s.fetched, [], 'the preview seam was never asked');
    const hosts = f.h.requests.slice(before).map((r) => `${r.method} ${r.path}`);
    assert.equal(hosts.some((h) => /example/.test(h)), false, `only relay routes: ${hosts.join(', ')}`);
  } finally { await f.cleanup(); }
});

test('AC2 nothing leaks: the card and text never reach the relay in the clear, the disk unencrypted, or an IPC error', async () => {
  const { f } = await fixture();
  try {
    const ref = await f.ref(ALICE);
    await generate(f, ref);
    await f.call('messages.send', { ref, text: TEXT, quoteRef: '' });
    await f.settled('sent');
    const egress = JSON.stringify(f.h.requests);
    for (const secret of [TITLE, DESCRIPTION, 'news.example']) assert.equal(egress.includes(secret), false, `${secret} only inside libsignal ciphertext at the relay`);
    assert.deepEqual(await scanForSecrets(f.h.linked.s.dir, [TITLE, DESCRIPTION, 'news.example']), [], 'no plaintext byte of the card or link in the data dir');
    const err = await f.call('preview.generate', { ref: 'f'.repeat(32), text: TEXT }).catch((e) => e);
    assert.equal(err.message, 'capability refused', 'an unknown chat is refused whole, without detail');
  } finally { await f.cleanup(); }
});
