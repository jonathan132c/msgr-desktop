// MSGR-14.5-DESKTOP: the messages.react capability (registry schema, preload, main.ts wiring, the one renderer caller), the
// widened messages.list rows, the pure reaction rules (one emoji grapheme, per-reactor last-writer-wins equal to the account
// state's, the renderer-facing summary) and the no-identifier rule over every answer of a real reaction round trip.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import * as boundaryModule from '../dist/main/reactions-boundary.js';
import { supersedes as accountSupersedes } from '../dist/main/account-sync-reducers.js';
import { capabilities } from '../dist/main/security.js';
import { idParts, maxReactors, nextReactions, pickerReactions, quickReactions, reactionsValue, summarize, supersedes, validEmoji, validReactions } from '../dist/main/reactions.js';
import { alice, messagesFixture } from './fixtures/messages/harness.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
/** The whole `const channels = Object.freeze([ ... ]);` array of a preload source: its quoted names in order, or null when the
 * list holds anything but quoted names, commas and whitespace (a spread, an identifier, a call), so nothing can ride along. */
const preloadChannels = (source) => {
  const body = source.match(/const channels = Object\.freeze\(\[([^\]]*)\]\);/)?.[1];
  if (body === undefined || body.replace(/'[a-zA-Z.]+'/g, '').replace(/[\s,]/g, '') !== '') return null;
  return [...body.matchAll(/'([a-zA-Z.]+)'/g)].map((m) => m[1]);
};

test('the registry gains exactly messages.react: opaque row + message refs, the emoji and a remove flag in; a flag and a state out; no id, aci or key field', () => {
  assert.deepEqual(capabilities['messages.react'], { request: { ref: 'string', messageRef: 'string', emoji: 'string', remove: 'boolean' },
    response: { schemaVersion: 'number', reacted: 'boolean', state: 'string' } });
  for (const field of [...Object.keys(capabilities['messages.react'].request), ...Object.keys(capabilities['messages.react'].response)]) {
    assert.doesNotMatch(field, /aci|hash|number|phone|uuid|guid|key|^id$|conversation|author|reactor|timestamp/i, field);
  }
  assert.deepEqual([capabilities['messages.list'].response.reactions, capabilities['messages.list'].response.reactable], ['string', 'boolean']);
  assert.deepEqual(Object.keys(boundaryModule), ['reactionsBoundary']);
});

test('the preload bridges messages.react; main.ts composes the boundary over the one message path and gives the list view this account\'s aci', async () => {
  const preload = await read('src/preload/preload.cjs'), main = await read('src/main/main.ts');
  // MSGR-11.109-DESKTOP: the WHOLE list, from `Object.freeze([` through its closing `]);`, equals the registry (the canonical
  // timer metadata rides the existing chats.timer / setter channels, so no channel is added for it).
  assert.deepEqual(preloadChannels(preload), Object.keys(capabilities));
  assert.ok(preloadChannels(preload).includes('messages.react'));
  assert.match(main, /\.\.\.reactionsBoundary\(\(\) => messages\)/);
  assert.match(main, /const ownAci = \(\) => \{ const c = link\.context\(\); return c\.state === 'ready-for-initial-sync' \? c\.aci : null; \}/);
  assert.match(main, /searchBoundary\(\(\) => search, \(\) => chats, Date\.now, \(\) => receipts, \(\) => attachments, \(\) => quoteAuthors,\n\s+ownAci, \(\) => profiles\.revision\(\), screenshots\.searchLocks\)/);
});

test('MSGR-11.109 AC1: the preload pin rejects an appended, an inserted or an unparsed channel; the old prefix-anchored pattern let an insertion through', async () => {
  const preload = await read('src/preload/preload.cjs');
  // The array's closing `']);` (whatever its last channel), so the controls survive a channel appended to the list.
  const appended = preload.replace("']);", "', 'evil.channel']);");
  const inserted = preload.replace("'boundary.status',", "'evil.channel', 'boundary.status',");
  const smuggled = preload.replace("']);", "', ...extra]);");
  for (const [name, doctored] of [['appended', appended], ['inserted', inserted], ['smuggled', smuggled]]) {
    assert.notEqual(doctored, preload, `${name}: the control really changed the source`);
    assert.notDeepEqual(preloadChannels(doctored), Object.keys(capabilities), `${name}: the full-list pin rejects it`);
  }
  // The pattern this test used before only anchored at 'preview.generate', so it accepted anything inserted before it.
  assert.match(inserted, /'preview\.generate', 'preview\.cancel', 'preview\.card',/, 'the hole the full-list pin closes');
});

test('reactions.js is the only renderer script that invokes messages.react, and it reaches no storage, network or log; its emoji lists are the main process\'s', async () => {
  const dir = new URL('../src/renderer/', import.meta.url);
  for (const file of (await readdir(dir)).filter((f) => f.endsWith('.js'))) {
    assert.equal(/messages\.react/.test(await readFile(new URL(file, dir), 'utf8')), file === 'reactions.js', file);
  }
  const source = await read('src/renderer/reactions.js');
  assert.doesNotMatch(source, /console\.|localStorage|sessionStorage|indexedDB|fetch\(|XMLHttpRequest|WebSocket|innerHTML|insertAdjacentHTML/);
  assert.match(source, /^'use strict';\n/); assert.match(source, /\n\(\(\) => \{\n[\s\S]*\n\}\)\(\);\n$/, 'wrapped: adds no global');
  const list = (name) => JSON.parse(source.match(new RegExp(`const ${name} = (\\[[^\\]]*\\]);`))[1].replaceAll("'", '"'));
  assert.deepEqual(list('quickReactions'), [...quickReactions]);
  assert.deepEqual(list('pickerReactions'), [...pickerReactions]);
  assert.deepEqual(pickerReactions.slice(0, 6), [...quickReactions], 'the picker starts with the quick row, as on the phone');
});

test('one emoji grapheme, at most 64 UTF-8 bytes (content-schema.md "Reaction emoji validation"); every list emoji passes', () => {
  for (const ok of ['❤️', '👍', '👍🏽', '👨‍👩‍👧‍👦', '🏳️‍🌈', '🇩🇪', '🏴󠁧󠁢󠁳󠁣󠁴󠁿', '#️⃣', '1️⃣', '🦊', ...pickerReactions]) assert.equal(validEmoji(ok), true, ok);
  for (const bad of ['', 'a', 'ok', '1', '👍👍', '👍 ', ' 👍', '\u0000', '‍', '🇩', '❤️x', 'x'.repeat(65), '👨‍👩‍👧‍👦'.repeat(3), 7, null, undefined]) {
    assert.equal(validEmoji(bad), false, JSON.stringify(bad));
  }
});

test('per-reactor last-writer-wins, the account state\'s rule exactly (newer, else the later UTF-8 emoji); removal is a dated entry; the reactor bound refuses', () => {
  const pairs = [[[1, '👍'], [2, '❤️']], [[2, '❤️'], [1, '👍']], [[5, '👍'], [5, '😂']], [[5, '😂'], [5, '👍']], [[5, '👍'], [5, '👍']], [[5, ''], [5, '👍']], [[5, '👍'], [5, '']]];
  for (const [a, b] of pairs) assert.equal(supersedes(a, b), accountSupersedes(a, b), JSON.stringify([a, b]));
  let slot = nextReactions(undefined, A, '👍', 10);
  assert.deepEqual(slot, { [A]: [10, '👍'] });
  assert.equal(nextReactions(slot, A, '😂', 9), 'unchanged', 'older');
  assert.equal(nextReactions(slot, A, '👍', 10), 'unchanged', 'a replay');
  slot = nextReactions(slot, B, '👍', 3);
  assert.deepEqual(Object.keys(slot), [A, B], 'reactor keys sorted (byte-stable records)');
  slot = nextReactions(slot, A, '', 11);
  assert.deepEqual(slot[A], [11, ''], 'removed, dated');
  assert.equal(nextReactions(slot, A, '😮', 10), 'unchanged', 'a stale add after the removal never re-adds');
  for (const bad of [['not-an-aci', '👍', 1], [A, 'ok', 1], [A, '👍', -1], [A, '👍', 1.5]]) assert.equal(nextReactions(slot, ...bad), 'refused', JSON.stringify(bad));
  const full = Object.fromEntries(Array.from({ length: maxReactors }, (_, i) => [`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, [1, '👍']]));
  assert.equal(validReactions(full), true);
  assert.equal(nextReactions(full, A, '👍', 2), 'refused', 'no reactor past the bound');
  for (const bad of [{}, [], { [A]: [1] }, { [A]: [1, 'ok'] }, { x: [1, '👍'] }, { [A]: [-1, '👍'] }]) assert.equal(validReactions(bad), false, JSON.stringify(bad));
});

test('the renderer sees only emoji, counts and whether this account reacted: most first, removals hidden; ids parse back to author and time', () => {
  const slot = { [A]: [3, '👍'], [B]: [4, '👍'], 'cccccccc-cccc-4ccc-8ccc-cccccccccccc': [5, '❤️'], 'dddddddd-dddd-4ddd-8ddd-dddddddddddd': [6, ''] };
  assert.deepEqual(summarize(slot, A), [{ emoji: '👍', count: 2, own: true }, { emoji: '❤️', count: 1, own: false }]);
  assert.equal(reactionsValue(summarize(slot, A)), '👍:2:1 ❤️:1:0');
  assert.equal(reactionsValue(summarize(null, A)), '');
  assert.deepEqual(idParts(`${A}:1800000000000`), { author: A, at: 1800000000000 });
  for (const bad of ['x:1', `${A}:`, `${A}:01`, `${A}:-1`, A]) assert.equal(idParts(bad), null, bad);
});

test('nothing identifying crosses IPC in a real round trip: messages.react answers a flag and a state; the rows a summary', async () => {
  const f = await messagesFixture();
  try {
    const ref = await f.ref('Alice Liddell'), sent = await f.call('messages.send', { ref, text: 'react to me', quoteRef: '' });
    await f.settled('sent');
    const answer = await f.call('messages.react', { ref, messageRef: sent.messageRef, emoji: '👍', remove: false });
    await f.settled('reacted');
    assert.deepEqual(Object.keys(answer), ['schemaVersion', 'reacted', 'state']);
    const rows = await f.transcript('Alice Liddell');
    assert.deepEqual(rows.map((r) => [r.reactions, r.reactable]), [['👍:1:1', true]]);
    const joined = JSON.stringify([answer, ...rows, ...f.responses]);
    for (const id of [alice, f.h.ctx.aci, 'conv-alice']) assert.ok(!joined.includes(id), id);
  } finally { await f.cleanup(); }
});
