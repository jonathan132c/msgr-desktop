// MSGR-14.16-DESKTOP: the shared wire contract and the pure preview policy through the production modules. The content-schema
// linkPreview field (messages-codec.ts) against the SHARED msgr-ios fixture (Tests/Fixtures/link-preview.json, copied verbatim
// to fixtures/link-preview/, its sha256 pinned in provenance.json): canonical vectors re-encode byte-exact, the tolerant reading
// rules drop the card (or a field) and never the text; link-preview.ts picks the draft's FIRST https link, cleans metadata once
// at ingest (control / format / private-use removed, whitespace collapsed, 200 / 300 caps, no second entity decode) and keeps a
// received card only when its url is one of the body's links; createLinkPreviews() stages one card per chat behind the synced
// setting and an explicit generate, never blocks a send, and drops a stale card. Controlled ports only, every wait on a promise.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { decodePeerDocument, encodeText, linkPreviewOptional, linkPreviewWire, maxPreviewUrlBytes, readLinkPreview } from '../dist/main/messages-codec.js';
import { cleanMeta, createLinkPreviews, linkPreviewsOn, previewTarget, receivedCard, storedCard } from '../dist/main/link-preview.js';
import { maxPreviewDescription, maxPreviewTitle } from '../dist/main/search.js';
import { pad } from '../dist/main/sync-codec.js';
import { canonical } from './fixtures/account-sync/phone.mjs';

const fixtureUrl = new URL('./fixtures/link-preview/link-preview.json', import.meta.url);
const shared = JSON.parse(await readFile(fixtureUrl, 'utf8'));
const vector = (name) => shared.vectors.find((v) => v.name === name);
/** The producer's bytes of a vector document: canonical JSON written independently of the production writer, padded. */
const bytesOf = (doc) => pad(Buffer.from(canonical(doc), 'utf8'));
const ROW = 'a'.repeat(32), OTHER = 'b'.repeat(32);

test('the shared fixture is the msgr-ios bytes, unedited: its sha256 equals the provenance record', async () => {
  const provenance = JSON.parse(await readFile(new URL('./fixtures/link-preview/provenance.json', import.meta.url), 'utf8'));
  assert.equal(createHash('sha256').update(await readFile(fixtureUrl)).digest('hex'), provenance.fixture.sha256);
  assert.deepEqual(shared.vectors.map((v) => v.name), ['full', 'minimal', 'malformedPreview', 'httpURL', 'malformedImage', 'unknownFields', 'urlAbsentFromBody']);
});

test('canonical vectors (full, minimal, urlAbsentFromBody) decode and re-encode to exactly the producer bytes', () => {
  for (const name of ['full', 'minimal', 'urlAbsentFromBody']) {
    const { document } = vector(name), bytes = bytesOf(document);
    const doc = decodePeerDocument(bytes);
    assert.equal(doc.kind, 'text', name);
    assert.ok(doc.linkPreview, `${name} keeps its card`);
    const again = encodeText(doc.timestamp, doc.body, doc.expireTimerSeconds ?? 0, null, doc.linkPreview);
    assert.equal(Buffer.compare(again, bytes), 0, `${name} re-encodes byte-exact`);
  }
});

test('every vector reads as the producer expects: text always kept, card / field dropped exactly as published', () => {
  for (const v of shared.vectors) {
    const doc = decodePeerDocument(bytesOf(v.document));
    assert.equal(doc.kind, 'text', `${v.name}: the text is never Unsupported`);
    assert.equal(doc.body, v.document.body, `${v.name}: the body is kept`);
    if (v.expect === null) { assert.equal(doc.linkPreview, undefined, `${v.name}: no card`); continue; }
    const p = doc.linkPreview;
    assert.deepEqual({ url: p.url, title: p.title, description: p.description, image: p.image !== null },
      { url: v.expect.url, title: v.expect.title, description: v.expect.description, image: v.expect.image }, v.name);
  }
});

test('a received card is kept only when its url is one of the body\'s links (urlAbsentFromBody dropped, the text kept)', () => {
  const absent = decodePeerDocument(bytesOf(vector('urlAbsentFromBody').document));
  assert.equal(receivedCard(absent.body, absent.linkPreview), null);
  const full = decodePeerDocument(bytesOf(vector('full').document));
  assert.deepEqual(receivedCard(full.body, full.linkPreview), { url: 'https://news.example/a?b=1', title: 'Headline', description: 'Short summary.' });
});

test('a card-less text keeps its pre-5.13 bytes, and the writer refuses a card the reader would drop', () => {
  assert.equal(Buffer.compare(encodeText(5, 'plain https://news.example/', 0, null, null), encodeText(5, 'plain https://news.example/')), 0);
  assert.equal(encodeText(5, 'plain https://news.example/').toString('utf8').includes('linkPreview'), false);
  const card = (o) => ({ url: 'https://news.example/', title: null, description: null, image: null, ...o });
  for (const bad of [card({ url: 'http://news.example/' }), card({ url: 'javascript:alert(1)' }), card({ url: `https://x.example/${'a'.repeat(maxPreviewUrlBytes)}` }), card({ title: 7 })]) {
    assert.throws(() => encodeText(5, 'text https://news.example/', 0, null, bad), /text refused/);
  }
  assert.deepEqual(Object.keys(linkPreviewWire), ['text.linkPreview', 'linkPreview.url', 'linkPreview.title', 'linkPreview.description', 'linkPreview.image']);
  assert.deepEqual([...linkPreviewOptional], ['text.linkPreview', 'linkPreview.title', 'linkPreview.description', 'linkPreview.image']);
  assert.equal(readLinkPreview({ url: 'https://ok.example/', title: ['x'] }).title, null, 'a mistyped title drops only the title');
});

test('previewTarget is the draft\'s FIRST https link as it stands in the text; http links and plain text get none', () => {
  assert.equal(previewTarget('see http://plain.example/a then https://news.example/a?b=1, and https://two.example/'), 'https://news.example/a?b=1');
  assert.equal(previewTarget('(HTTPS://Example.COM/Path).'), 'HTTPS://Example.COM/Path');
  for (const none of ['no link', 'http://only.example/', 'javascript:alert(1)', 'https://127.0.0.1/', 'https://user:pw@host.example/']) assert.equal(previewTarget(none), null, none);
});

test('cleanMeta: control / zero-width / bidi / private-use characters gone, whitespace collapsed, caps kept, no second entity decode', () => {
  assert.equal(cleanMeta('  A​‮B\u0000 \n\t C  ', 50), 'AB C');
  assert.equal(cleanMeta('Fish &amp; <b>chips</b>', 50), 'Fish &amp; <b>chips</b>', 'already-plain text survives verbatim');
  assert.equal(cleanMeta('x'.repeat(500), maxPreviewTitle).length, maxPreviewTitle);
  assert.equal(cleanMeta('y'.repeat(500), maxPreviewDescription).length, maxPreviewDescription);
  assert.equal(cleanMeta(`${'z'.repeat(199)}😀`, 200), 'z'.repeat(199), 'a cut never leaves half a surrogate pair');
  for (const empty of ['', '   ', '​', 7, null]) assert.equal(cleanMeta(empty, 10), null);
  assert.deepEqual(storedCard({ url: 'https://a.example/', title: ' T‮ ', description: null, image: null }), { url: 'https://a.example/', title: 'T', description: null });
});

test('the synced setting gates generation and fails closed: unknown / unreadable / no store = off', () => {
  assert.equal(linkPreviewsOn(null), false);
  assert.equal(linkPreviewsOn({ get: () => { throw new Error('locked'); } }), false);
  assert.equal(linkPreviewsOn({ get: () => undefined }), false);
});

/** Controlled ports: the fetch is a promise the test settles; every call is recorded. */
function ports({ enabled = true, direct = true } = {}) {
  const fetches = [], parses = [];
  let release = null;
  const p = { enabled: () => enabled, direct: (ref) => (ref === ROW || ref === OTHER ? direct : null),
    fetchPage: (url, signal) => new Promise((resolve, reject) => { fetches.push({ url, signal }); release = { resolve, reject };
      signal.addEventListener('abort', () => reject(new Error('preview cancelled'))); }),
    parse: async (page) => { parses.push(Buffer.from(page).toString('utf8')); return { title: ' Headline​ ', description: 'Short summary.' }; } };
  return { p, fetches, parses, page: (text = '<title>x</title>') => release.resolve(Buffer.from(text)), fail: () => release.reject(new Error('preview refused')) };
}
const flush = () => new Promise(setImmediate);

test('generate builds the card for the first https link; the next send of the SAME link takes it once (sanitized)', async () => {
  const c = ports(), previews = createLinkPreviews(c.p);
  const pending = previews.generate(ROW, 'Read this: https://news.example/a?b=1');
  await flush();
  assert.deepEqual(c.fetches.map((f) => f.url), ['https://news.example/a?b=1'], 'the validated fetch got the allowed URL');
  c.page();
  assert.deepEqual(await pending, { state: 'ready', title: 'Headline', description: 'Short summary.' });
  const card = previews.take(ROW, 'Read this: https://news.example/a?b=1 (edited around it)');
  assert.deepEqual(card, { url: 'https://news.example/a?b=1', title: 'Headline', description: 'Short summary.', image: null });
  assert.equal(previews.take(ROW, 'Read this: https://news.example/a?b=1'), null, 'consumed by the first send');
});

test('a staged card rides only while its url is still the text\'s first https link', async () => {
  const c = ports(), previews = createLinkPreviews(c.p);
  const pending = previews.generate(ROW, 'https://news.example/a'); await flush(); c.page(); await pending;
  assert.equal(previews.take(ROW, 'now https://other.example/ first, then https://news.example/a'), null);
});

test('off (setting) and none (group, no https link) fetch nothing; an unknown row refuses the whole call', async () => {
  const off = ports({ enabled: false });
  assert.equal((await createLinkPreviews(off.p).generate(ROW, 'https://news.example/')).state, 'off');
  const group = ports({ direct: false });
  assert.equal((await createLinkPreviews(group.p).generate(ROW, 'https://news.example/')).state, 'none');
  const plain = ports();
  assert.equal((await createLinkPreviews(plain.p).generate(ROW, 'http://news.example/ only')).state, 'none');
  assert.deepEqual([off.fetches.length, group.fetches.length, plain.fetches.length], [0, 0, 0]);
  await assert.rejects(createLinkPreviews(plain.p).generate('c'.repeat(32), 'https://news.example/'), /preview refused/);
  await assert.rejects(createLinkPreviews(plain.p).generate('not-a-ref', 'https://news.example/'), /preview refused/);
});

test('a refused or failed fetch is a payload-free failed: no card is staged and the send goes plain', async () => {
  const c = ports(), previews = createLinkPreviews(c.p);
  const pending = previews.generate(ROW, 'https://news.example/a'); await flush(); c.fail();
  assert.deepEqual(await pending, { state: 'failed', title: '', description: '' });
  assert.equal(previews.take(ROW, 'https://news.example/a'), null);
});

test('a worker failure (parse rejects) and a page naming nothing are failed too', async () => {
  const c = ports();
  const broken = createLinkPreviews({ ...c.p, parse: async () => { throw new Error('media worker exited'); } });
  const a = broken.generate(ROW, 'https://news.example/a'); await flush(); c.page();
  assert.equal((await a).state, 'failed');
  const d = ports(), empty = createLinkPreviews({ ...d.p, parse: async () => ({ title: '​', description: null }) });
  const b = empty.generate(ROW, 'https://news.example/a'); await flush(); d.page();
  assert.equal((await b).state, 'failed');
});

test('explicit cancel (Remove / chat switch) aborts the fetch: answered cancelled, nothing staged, never failed', async () => {
  const c = ports(), previews = createLinkPreviews(c.p);
  const pending = previews.generate(ROW, 'https://news.example/a'); await flush();
  previews.cancel(ROW);
  assert.equal(c.fetches[0].signal.aborted, true, 'the fetch itself was aborted');
  assert.equal((await pending).state, 'cancelled');
  assert.equal(previews.take(ROW, 'https://news.example/a'), null);
});

test('send never waits: a send during the fetch takes nothing at once, aborts the fetch, and the late page stages nothing', async () => {
  const c = ports(), previews = createLinkPreviews(c.p);
  const pending = previews.generate(ROW, 'https://news.example/a'); await flush();
  assert.equal(previews.take(ROW, 'https://news.example/a'), null, 'the send goes plain at once');
  assert.equal(c.fetches[0].signal.aborted, true);
  assert.equal((await pending).state, 'cancelled');
  assert.equal(previews.take(ROW, 'https://news.example/a'), null);
});

test('one card per chat: a newer generate replaces the older one (cancelled); other chats keep theirs', async () => {
  const c = ports(), previews = createLinkPreviews(c.p);
  const other = previews.generate(OTHER, 'https://other.example/'); await flush(); c.page();
  assert.equal((await other).state, 'ready');
  const first = previews.generate(ROW, 'https://news.example/a'); await flush();
  const second = previews.generate(ROW, 'https://news.example/a'); await flush();
  assert.equal((await first).state, 'cancelled');
  c.page(); assert.equal((await second).state, 'ready');
  assert.ok(previews.take(OTHER, 'https://other.example/'), 'the other chat\'s card is untouched');
  previews.reset();
  assert.equal(previews.take(ROW, 'https://news.example/a'), null, 'reset (the wipe) drops every staged card');
});
