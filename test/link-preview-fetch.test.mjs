// MSGR-14.16-DESKTOP AC2 (refused safely) through the PRODUCTION fetch port (link-preview-ports.ts previewFetcher) driven by its
// injected seams only: the node:https request shape (a fake ClientRequest / IncomingMessage pair the test answers), the DNS
// lookup and the timer. One test per refusal class; the request seam proves validation happens BEFORE any byte is requested.
// The isolation side: the page parser (link-preview-html.ts) is imported ONLY by the media worker (source pin), runs there over
// hostile pages, and the main process re-derives the worker's reply (media-decoder.ts checkPreviewReply). Every wait is a
// promise the fake settles; no wall clock, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readdir, readFile } from 'node:fs/promises';
import { maxHtmlBytes, maxRedirects, previewFetcher, refusedAddress } from '../dist/main/link-preview-ports.js';
import { decodeEntities, maxPreviewField as workerField, parsePreviewHtml } from '../dist/main/link-preview-html.js';
import { checkPreviewReply, createMediaDecoder, maxPreviewField, mediaProtocol } from '../dist/main/media-decoder.js';
import { prepareMedia } from '../dist/main/media-worker.js';

const PUBLIC = '93.184.216.34', PUBLIC6 = '2606:2800:220:1:248:1893:25c8:1946';
const payloadFree = /^(?:Error: )?preview (refused|failed|timed out|cancelled)$/;

/** The fake network edge: every request the port makes (url, options), answered by `route(url, options)` -> a response plan. */
function edge(route, { lookups = {} } = {}) {
  const requests = [], resolved = [];
  const lookup = async (host) => { resolved.push(host); const a = lookups[host]; if (a instanceof Error) throw a; return (a ?? [PUBLIC]).map((address) => ({ address, family: address.includes(':') ? 6 : 4 })); };
  const request = (url, options, onResponse) => {
    const req = new EventEmitter();
    req.destroyed = false; req.destroy = () => { req.destroyed = true; };
    req.end = () => { queueMicrotask(() => {
      const plan = route(url, options);
      if (!plan) return;
      const res = new EventEmitter();
      res.statusCode = plan.status ?? 200; res.headers = { 'content-type': 'text/html; charset=utf-8', ...(plan.headers ?? {}) }; res.resume = () => {};
      onResponse(res);
      (async () => { for (const chunk of plan.chunks ?? []) { await null; if (req.destroyed) return; res.emit('data', Buffer.from(chunk)); } if (!plan.hang && !req.destroyed) res.emit('end'); })();
    }); };
    requests.push({ url: url.href, options, req });
    return req;
  };
  return { requests, resolved, lookup, request };
}
/** Injected timers: armed here, fired only by the test (the production expiry path). */
function timers() { const list = []; return { list, timer: (fn, ms) => { const t = { fn, ms, live: true }; list.push(t); return () => { t.live = false; }; }, fire: (ms) => { for (const t of list.filter((x) => x.live && x.ms === ms)) { t.live = false; t.fn(); } } }; }
const page = (html) => ({ chunks: [html] });

test('refusedAddress: loopback, private, CGNAT, link-local, unique-local, unspecified, multicast, mapped and reserved ranges; public allowed', () => {
  for (const a of ['127.0.0.1', '10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.1.1', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255',
    '::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '64:ff9b::a00:1', 'ff02::1', 'not-an-ip', '']) assert.equal(refusedAddress(a), true, a);
  for (const a of [PUBLIC, '8.8.8.8', '172.32.0.1', PUBLIC6]) assert.equal(refusedAddress(a), false, a);
});

test('refusedAddress: IPv6 transition ranges that embed an IPv4 address (6to4, Teredo, IPv4-compatible) are refused; IPv4 stays allowed', () => {
  for (const a of ['2002:c0a8:1::', '2002:7f00:1::1', '2002::', '2001::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2', '::7f00:1', '::a00:1', '::c0a8:101', '::8.8.8.8']) {
    assert.equal(refusedAddress(a), true, a);
  }
  for (const a of [PUBLIC, '8.8.8.8', '1.1.1.1', PUBLIC6, '2001:4860:4860::8888']) assert.equal(refusedAddress(a), false, a);
});

for (const [label, address] of [['loopback', '127.0.0.1'], ['RFC 1918 10/8', '10.0.0.1'], ['RFC 1918 172.16/12', '172.16.0.1'], ['RFC 1918 192.168/16', '192.168.1.1'],
  ['link-local', '169.254.169.254'], ['IPv6 loopback', '::1'], ['IPv6 link-local', 'fe80::1'], ['IPv6 unique-local', 'fc00::1'], ['unspecified', '0.0.0.0']]) {
  test(`AC2 a host resolving to ${label} (${address}) is refused BEFORE any request byte`, async () => {
    const e = edge(() => page('<title>never</title>'), { lookups: { 'inside.example': [address] } });
    await assert.rejects(previewFetcher({ request: e.request, lookup: e.lookup })('https://inside.example/', new AbortController().signal), payloadFree);
    assert.deepEqual([e.resolved, e.requests.length], [['inside.example'], 0], 'resolved, then refused with the request seam never called');
  });
}

test('AC2 any refused address among several refuses the host (the connection could be steered to it)', async () => {
  const e = edge(() => page('x'), { lookups: { 'mixed.example': [PUBLIC, '10.1.2.3'] } });
  await assert.rejects(previewFetcher({ request: e.request, lookup: e.lookup })('https://mixed.example/', new AbortController().signal), /preview refused/);
  assert.equal(e.requests.length, 0);
});

test('the connection is bound to the validated address (DNS rebinding cannot swap it); no cookie, credential or pooled socket', async () => {
  let calls = 0;
  const e = edge(() => page('<title>ok</title>'));
  // A resolver that rebinds: public at validation, private on any later resolution.
  const rebinding = async () => (calls++ === 0 ? [{ address: PUBLIC, family: 4 }] : [{ address: '127.0.0.1', family: 4 }]);
  const body = await previewFetcher({ request: e.request, lookup: rebinding })('https://rebind.example/a', new AbortController().signal);
  assert.equal(body.toString(), '<title>ok</title>');
  const { options } = e.requests[0];
  const asked = await new Promise((resolve) => options.lookup('rebind.example', {}, (err, address, family) => resolve([err, address, family])));
  const all = await new Promise((resolve) => options.lookup('rebind.example', { all: true }, (err, list) => resolve([err, list])));
  assert.deepEqual(asked, [null, PUBLIC, 4], 'the socket gets only the validated address');
  assert.deepEqual(all, [null, [{ address: PUBLIC, family: 4 }]]);
  assert.equal(calls, 1, 'the name was resolved once, by the validation');
  assert.deepEqual([options.agent, options.method, options.servername], [false, 'GET', 'rebind.example']);
  assert.deepEqual(Object.keys(options.headers), ['accept'], 'no cookie, Authorization or other credential header');
});

test('AC2 a redirect to a private-resolving host refuses the whole fetch: the target is never requested', async () => {
  const e = edge((url) => (url.hostname === 'public.example' ? { status: 302, headers: { location: 'https://internal.example/admin' } } : page('secret')),
    { lookups: { 'internal.example': ['192.168.0.10'] } });
  await assert.rejects(previewFetcher({ request: e.request, lookup: e.lookup })('https://public.example/', new AbortController().signal), /preview refused/);
  assert.deepEqual(e.requests.map((r) => r.url), ['https://public.example/']);
});

test('AC2 a redirect to an IP literal in a private range (no DNS) is refused the same way', async () => {
  const e = edge((url) => (url.hostname === 'public.example' ? { status: 301, headers: { location: 'https://[::1]:8443/' } } : page('secret')));
  await assert.rejects(previewFetcher({ request: e.request, lookup: e.lookup })('https://public.example/', new AbortController().signal), /preview refused/);
  assert.equal(e.requests.length, 1);
});

test('AC2 an https -> http redirect refuses the whole fetch', async () => {
  const e = edge((url) => (url.protocol === 'https:' ? { status: 302, headers: { location: 'http://public.example/plain' } } : page('x')));
  await assert.rejects(previewFetcher({ request: e.request, lookup: e.lookup })('https://public.example/', new AbortController().signal), /preview refused/);
  assert.equal(e.requests.length, 1);
});

test(`AC2 at most ${maxRedirects} redirects: a chain of ${maxRedirects} (each re-validated) is followed, one more is refused`, async () => {
  const chain = (n) => edge((url) => { const hop = Number(url.pathname.slice(1)); return hop < n ? { status: 302, headers: { location: `/${hop + 1}` } } : page(`<title>hop ${hop}</title>`); });
  const ok = chain(maxRedirects);
  assert.equal((await previewFetcher({ request: ok.request, lookup: ok.lookup })('https://hops.example/0', new AbortController().signal)).toString(), `<title>hop ${maxRedirects}</title>`);
  assert.equal(ok.resolved.length, maxRedirects + 1, 'every hop was resolved and validated again');
  const over = chain(maxRedirects + 1);
  await assert.rejects(previewFetcher({ request: over.request, lookup: over.lookup })('https://hops.example/0', new AbortController().signal), /preview refused/);
  assert.equal(over.requests.length, maxRedirects + 1, 'the hop past the limit is never requested');
});

test('AC2 non-https, credentialed and unparseable targets are refused before resolution', async () => {
  const e = edge(() => page('x'));
  for (const url of ['http://plain.example/', 'https://user:pw@host.example/', 'ftp://files.example/', 'not a url']) {
    await assert.rejects(previewFetcher({ request: e.request, lookup: e.lookup })(url, new AbortController().signal), /preview refused/, url);
  }
  assert.deepEqual([e.resolved.length, e.requests.length], [0, 0]);
});

test('AC2 hostile size: the HTML read stops at the cap (only the first bytes are kept, the request is destroyed)', async () => {
  const e = edge(() => ({ chunks: ['aaaa', 'bbbb', 'cccc', 'dddd'], hang: true }));
  const body = await previewFetcher({ request: e.request, lookup: e.lookup, limit: 10 })('https://big.example/', new AbortController().signal);
  assert.equal(body.toString(), 'aaaabbbbcc');
  assert.equal(e.requests[0].req.destroyed, true);
  assert.equal(maxHtmlBytes, 1_048_576);
});

test('AC2 a non-HTML answer or a non-2xx status is failed (never parsed)', async () => {
  for (const plan of [{ chunks: ['%PDF'], headers: { 'content-type': 'application/pdf' } }, { status: 500, chunks: ['x'] }, { status: 302, chunks: [] }]) {
    const e = edge(() => plan);
    await assert.rejects(previewFetcher({ request: e.request, lookup: e.lookup })('https://odd.example/', new AbortController().signal), /preview failed/);
  }
});

test('AC2 timeout: the 10 s overall budget expiring on the injected timer fails the fetch (the production expiry path)', async () => {
  const t = timers(), e = edge(() => ({ chunks: ['<ti'], hang: true }));
  const pending = previewFetcher({ request: e.request, lookup: e.lookup, timer: t.timer })('https://slow.example/', new AbortController().signal);
  await new Promise(setImmediate);
  t.fire(10_000);
  await assert.rejects(pending, /preview timed out/);
  assert.equal(e.requests[0].req.destroyed, true);
});

test('AC2 timeout: the idle timeout (no byte for 5 s) is its own expiry, distinct from the overall budget', async () => {
  const t = timers(), e = edge(() => ({ chunks: [], hang: true }));
  const pending = previewFetcher({ request: e.request, lookup: e.lookup, timer: t.timer })('https://idle.example/', new AbortController().signal);
  await new Promise(setImmediate);
  t.fire(5000);
  await assert.rejects(pending, /preview timed out/);
  assert.equal(t.list.find((x) => x.ms === 10_000).live, false, 'the budget timer was disarmed, not fired');
});

test('explicit stop (Remove / chat switch / send), distinct from expiry: the abort cancels at once and destroys the request', async () => {
  const t = timers(), e = edge(() => ({ chunks: [], hang: true })), stop = new AbortController();
  const pending = previewFetcher({ request: e.request, lookup: e.lookup, timer: t.timer })('https://slow.example/', stop.signal);
  await new Promise(setImmediate);
  stop.abort();
  await assert.rejects(pending, /preview cancelled/);
  assert.equal(e.requests[0].req.destroyed, true);
  assert.equal(t.list.every((x) => !x.live), true, 'no timer is left armed');
});

test('errors are payload-free: no URL, host or page reaches an error message', async () => {
  const e = edge(() => ({ status: 404, chunks: ['canary-page'] }), { lookups: { 'canary-host.example': [PUBLIC] } });
  const err = await previewFetcher({ request: e.request, lookup: e.lookup })('https://canary-host.example/canary-path', new AbortController().signal).catch((x) => x);
  assert.match(err.message, payloadFree);
  assert.equal(`${err.message}${err.stack}`.includes('canary'), false);
});

test('isolation: link-preview-html.ts is imported ONLY by media-worker.ts (the page is never parsed in the main process)', async () => {
  const dir = new URL('../src/main/', import.meta.url), importers = [];
  for (const file of (await readdir(dir)).filter((f) => f.endsWith('.ts'))) if (/from '\.\/link-preview-html\.js'/.test(await readFile(new URL(file, dir), 'utf8'))) importers.push(file);
  assert.deepEqual(importers, ['media-worker.ts']);
  assert.equal(maxPreviewField, workerField, 'the main process mirrors the worker\'s field bound');
});

test('the worker reads a page as TEXT: og metadata first, entities decoded ONCE, tags dropped, script / style / comments never metadata', () => {
  const html = `<!doctype html><html><head><!-- <meta property="og:title" content="from a comment"> -->
    <script>document.write('<meta property="og:title" content="from a script">')</script><style>.x{}</style>
    <TITLE>Fallback <b>title</b></TITLE><meta name="description" content="Fish &amp;amp; chips &lt;b&gt; &#x1F600; &#0; &bogus;">
    <meta property="og:title" content=" The &quot;real&quot; headline "></head><body>x</body></html>`;
  assert.deepEqual(parsePreviewHtml(Buffer.from(html)), { title: 'The "real" headline', description: 'Fish &amp; chips <b> 😀  &bogus;'.replace('  ', ' ') });
  assert.deepEqual(parsePreviewHtml(Buffer.from('<title>Only a <i>title</i></title>')), { title: 'Only a title', description: null });
  assert.equal(decodeEntities('&amp;lt;'), '&lt;', 'one pass only');
});

test('hostile pages: deep nesting, unterminated script, entity floods and over-long fields stay bounded and linear', () => {
  const deep = `${'<div>'.repeat(200_000)}<title>deep</title>`;
  assert.equal(parsePreviewHtml(Buffer.from(deep)).title, 'deep');
  assert.deepEqual(parsePreviewHtml(Buffer.from(`<script>${'<meta property="og:title" content="x">'.repeat(1000)}`)), { title: null, description: null });
  const flood = parsePreviewHtml(Buffer.from(`<title>${'&amp;'.repeat(100_000)}</title>`)).title;
  assert.equal(flood.length, workerField);
  assert.equal(parsePreviewHtml(Buffer.from(`<meta name="description" content="${'d'.repeat(5000)}">`)).description.length, workerField);
  assert.deepEqual(parsePreviewHtml(Buffer.alloc(0)), { title: null, description: null });
});

test('hostile pages: an unterminated title or a meta content full of `<` with no `>` is stripped in linear time (the shared worker is never stalled)', () => {
  // Each `<` without a `>` once made the tag-strip scan to the end of the text and back: quadratic in the page.
  const pages = [`<title>${'<'.repeat(200_000)}`, `<title>a${'<b'.repeat(100_000)}</title>`, `<meta property="og:title" content="${'<'.repeat(200_000)}">`];
  for (const html of pages) {
    const started = performance.now();
    const meta = parsePreviewHtml(Buffer.from(html));
    const ms = performance.now() - started;
    assert.ok(ms < 1000, `parsed a ${html.length}-char hostile page in ${Math.round(ms)} ms`);
    assert.ok(meta.title === null || meta.title.length <= workerField);
  }
  assert.equal(parsePreviewHtml(Buffer.from('<title>a <b>bold</b> < c</title>')).title, 'a bold < c', 'a real tag still goes, a lone < stays text');
});

test('the worker answers purpose preview with title / description only (never the page bytes); main re-derives the reply', () => {
  const reply = prepareMedia({ v: mediaProtocol, id: 7, bytes: Buffer.from('<title>T</title>'), purpose: 'preview' });
  assert.deepEqual(reply, { v: mediaProtocol, id: 7, ok: true, preview: { title: 'T', description: null } });
  assert.deepEqual(checkPreviewReply(reply, 7), { title: 'T', description: null });
  const good = { v: mediaProtocol, id: 7, ok: true, preview: { title: 'T', description: null } };
  for (const [label, bad] of [['wrong id', { ...good, id: 8 }], ['bytes returned', { ...good, bytes: Buffer.from('page') }], ['refusal', { v: mediaProtocol, id: 7, ok: false, reason: 'malformed' }],
    ['extra field', { ...good, preview: { title: 'T', description: null, html: '<x>' } }], ['mistyped', { ...good, preview: { title: 1, description: null } }],
    ['over-long', { ...good, preview: { title: 'x'.repeat(maxPreviewField + 1), description: null } }], ['missing', { ...good, preview: undefined }]]) {
    assert.equal(checkPreviewReply(bad, 7), null, label);
  }
});

test('a worker crash, hang or off-shape reply rejects preview() (failed): never a main-process parse, never the page', async () => {
  const channel = (behave) => () => { const h = { post: (r) => behave(r, h), onMessage: (fn) => { h.msg = fn; }, onExit: (fn) => { h.exit = fn; }, kill: () => { h.killed = true; } }; return h; };
  const crashed = createMediaDecoder(channel((_r, h) => queueMicrotask(() => h.exit())));
  await assert.rejects(crashed.preview(Buffer.from('<title>x</title>')), /media worker exited/);
  const garbled = createMediaDecoder(channel((r, h) => queueMicrotask(() => h.msg({ v: mediaProtocol, id: r.id, ok: true, preview: { title: '<title>x</title>', description: null }, bytes: r.bytes }))));
  await assert.rejects(garbled.preview(Buffer.from('<title>x</title>')), /media reply refused/);
  let expire;
  const hung = createMediaDecoder(channel(() => {}), { timer: (fn) => { expire = fn; return () => {}; } });
  const pending = hung.preview(Buffer.from('<title>x</title>'));
  await new Promise(setImmediate); expire();
  await assert.rejects(pending, /media worker timed out/);
  for (const d of [crashed, garbled, hung]) d.stop();
});
