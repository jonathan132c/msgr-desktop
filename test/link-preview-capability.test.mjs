// MSGR-14.16-DESKTOP: the registry, preload and composition pins of preview.generate / preview.cancel / preview.card, and the
// whole-call refusals of link-preview-boundary.ts through the PRODUCTION dispatcher (security.ts dispatchCapability) over
// controlled services. No URL crosses IPC in either direction; a malformed or unknown ref refuses the whole call without detail.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as boundaryModule from '../dist/main/link-preview-boundary.js';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { entrypoint } from './fixtures/unlink/harness.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const refused = /capability refused/;
const CHAT = 'a'.repeat(32), MESSAGE = 'b'.repeat(32), TEXT = 'Read https://news.example/a';

test('the registry gains exactly preview.generate, preview.cancel and preview.card (followed only by MSGR-14.5-DESKTOP messages.react, MSGR-14.8-DESKTOP messages.pin / messages.pins, MSGR-14.9-DESKTOP\'s three timer channels, MSGR-15.8-DESKTOP chats.report and MSGR-14.7-DESKTOP messages.delete, then MSGR-16.4-DESKTOP username.*); no URL, host or key field either way', () => {
  assert.deepEqual(Object.keys(capabilities).slice(-19, -16), ['preview.generate', 'preview.cancel', 'preview.card']); // then messages.react, then MSGR-14.8-DESKTOP messages.pin / messages.pins, then MSGR-14.9-DESKTOP's timers, MSGR-15.8-DESKTOP chats.report and MSGR-14.7-DESKTOP messages.delete, then MSGR-16.4-DESKTOP username.*
  assert.deepEqual(capabilities['preview.generate'], { request: { ref: 'string', text: 'string' },
    response: { schemaVersion: 'number', state: 'string', title: 'string', description: 'string' } });
  assert.deepEqual(capabilities['preview.cancel'], { request: { ref: 'string' }, response: { schemaVersion: 'number', done: 'boolean' } });
  assert.deepEqual(capabilities['preview.card'], { request: { chatRef: 'string', messageRef: 'string' },
    response: { schemaVersion: 'number', state: 'string', title: 'string', description: 'string', index: 'number' } });
  for (const c of ['preview.generate', 'preview.cancel', 'preview.card']) {
    const fields = [...Object.keys(capabilities[c].request), ...Object.keys(capabilities[c].response)];
    assert.equal(fields.some((f) => /url|host|href|key|aci|image/i.test(f)), false, c);
  }
  assert.deepEqual(Object.keys(boundaryModule), ['linkPreviewBoundary']);
});

test('the preload bridges the three channels; main.ts composes the boundary, the validated fetch and the worker parse', async () => {
  const preload = await read('src/preload/preload.cjs'), main = await read('src/main/main.ts');
  for (const channel of ['preview.generate', 'preview.cancel', 'preview.card']) assert.match(preload, new RegExp(`'${channel.replace('.', '\\.')}'`));
  assert.match(main, /\.\.\.linkPreviewBoundary\(\(\) => linkPreviews, \(\) => search, \(\) => chats\)/);
  assert.match(main, /fetchPage: previewFetcher\(\), parse: \(page\) => media\.preview\(page\)/);
  assert.match(main, /enabled: \(\) => linkPreviewsOn\(openStore\)/);
  assert.match(main, /previews: \(\) => linkPreviews/, 'the message path consumes the staged card');
});

test('the renderer reaches previews only through preview.js: the three channels and the existing messages.openUrl, never a URL', async () => {
  const source = await read('src/renderer/preview.js');
  for (const channel of ['preview.generate', 'preview.cancel', 'preview.card', 'messages.openUrl']) assert.match(source, new RegExp(`invoke\\('${channel.replace('.', '\\.')}'`));
  assert.doesNotMatch(source, /fetch\(|XMLHttpRequest|WebSocket|innerHTML|insertAdjacentHTML|\.href\s*=|window\.open/);
  for (const other of ['compose.js', 'search.js', 'quote.js']) assert.doesNotMatch(await read(`src/renderer/${other}`), /preview\.(generate|cancel|card)/, other);
});

/** The production boundary over controlled services, called through the production dispatcher. */
function served() {
  const seen = [];
  const previews = { generate: async (ref, text) => { seen.push(['generate', ref, text]); return { state: 'ready', title: 'T', description: 'D' }; },
    cancel: (ref) => { seen.push(['cancel', ref]); } };
  const message = { messageRef: MESSAGE, text: TEXT, preview: { url: 'https://news.example/a', title: 'T', description: null } };
  const search = { quotable: (chat, ref) => (chat === CHAT && ref === MESSAGE ? message : null) };
  const chats = { rows: () => [{ ref: CHAT }] };
  const handlers = boundaryModule.linkPreviewBoundary(() => previews, () => search, () => chats);
  const call = (channel, payload, senderUrl = entrypoint) => dispatchCapability(handlers, { senderUrl, entrypoint, channel, payload });
  return { seen, call };
}

test('valid calls answer only state and plain text; a stored card answers its link index for messages.openUrl', async () => {
  const s = served();
  assert.deepEqual(await s.call('preview.generate', { ref: CHAT, text: TEXT }), { schemaVersion: 1, state: 'ready', title: 'T', description: 'D' });
  assert.deepEqual(await s.call('preview.cancel', { ref: CHAT }), { schemaVersion: 1, done: true });
  assert.deepEqual(await s.call('preview.card', { chatRef: CHAT, messageRef: MESSAGE }), { schemaVersion: 1, state: 'card', title: 'T', description: '', index: 0 });
  assert.deepEqual(s.seen, [['generate', CHAT, TEXT], ['cancel', CHAT]]);
});

test('whole-call refusals: missing, extra, mistyped fields, malformed or unlisted refs and a foreign sender never reach the service', async () => {
  const s = served();
  const bad = [['preview.generate', {}], ['preview.generate', { ref: CHAT }], ['preview.generate', { ref: CHAT, text: 1 }], ['preview.generate', { ref: 'x', text: TEXT }],
    ['preview.generate', { ref: CHAT, text: TEXT, url: 'https://news.example/' }], ['preview.cancel', { ref: [CHAT] }], ['preview.cancel', { ref: 'nope' }],
    ['preview.card', { chatRef: CHAT }], ['preview.card', { chatRef: 'c'.repeat(32), messageRef: MESSAGE }], ['preview.card', { chatRef: CHAT, messageRef: 'd'.repeat(32) }],
    ['preview.card', { chatRef: CHAT, messageRef: MESSAGE, index: 0 }]];
  for (const [channel, payload] of bad) await assert.rejects(s.call(channel, payload), refused, `${channel} ${JSON.stringify(payload)}`);
  await assert.rejects(s.call('preview.generate', { ref: CHAT, text: TEXT }, 'https://example.com/'), refused, 'foreign sender');
  assert.deepEqual(s.seen, []);
});
