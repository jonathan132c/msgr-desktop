// MSGR-18.3-DESKTOP: the contact profile's ONE new channel, chats.profile, as a reviewed, typed, read-only boundary: the registry
// entry, the preload channel list, the handler table main.ts composes, whole-call refusals through the production dispatcher
// (malformed, foreign sender, unknown / group / Note to Self ref), that nothing but the Username row's value crosses, and that a
// read writes and sends nothing (fixtures/contact-profile/state.mjs over fixtures/messages/harness.mjs). The panel's timer,
// Verify safety number and Block / Unblock reuse the existing channels; this ticket adds none for them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { capabilities } from '../dist/main/security.js';
import { ALICE, USERNAME, alice, profileFixture, resnapshot } from './fixtures/contact-profile/state.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('the registry gains exactly chats.profile before chats.status: typed, flat, read-only, no aci, key or id field', () => {
  const keys = Object.keys(capabilities), at = keys.indexOf('chats.profile');
  assert.deepEqual(keys.slice(at - 1, at + 2), ['sync.conversations', 'chats.profile', 'chats.status']);
  assert.deepEqual(capabilities['chats.profile'], { request: { ref: 'string' }, response: { schemaVersion: 'number', username: 'string' } });
  for (const field of [...Object.keys(capabilities['chats.profile'].request), ...Object.keys(capabilities['chats.profile'].response)]) {
    assert.doesNotMatch(field, /aci|key|identity|profile|conversation|id$|hash|number|phone|uuid/i, field);
  }
  assert.equal(Object.hasOwn(capabilities, 'chats.setBlocked'), false, 'no second block channel: the existing chats.block / chats.unblock flow');
});

test('the preload bridges it; main.ts serves the read-only table over the chat list; contact-profile.js invokes only it and profiles.view', async () => {
  const preload = await read('src/preload/preload.cjs'), main = await read('src/main/main.ts'), script = await read('src/renderer/contact-profile.js');
  assert.match(preload, /'sync\.conversations', 'chats\.profile', 'chats\.status',/);
  assert.match(main, /\.\.\.contactProfileBoundary\(\(\) => contactProfile\),/);
  assert.match(main, /createContactProfile\(\{ store: \(\) => openStore, linked: [^\n]*\n {2}members: \(\) => chats\.members\(\) \}\)/);
  const named = [...new Set([...script.matchAll(/'([a-z]+\.[a-zA-Z]+)'/g)].map((m) => m[1]).filter((c) => Object.hasOwn(capabilities, c)))].sort();
  assert.deepEqual(named, ['chats.profile', 'profiles.view']);
  assert.doesNotMatch(script, /innerHTML|outerHTML|insertAdjacentHTML|eval\(|new Function|fetch\(|XMLHttpRequest|WebSocket|localStorage|rgba/);
  assert.match(script, /^'use strict';\n/); assert.match(script, /\n\(\(\) => \{\n[\s\S]*\n\}\)\(\);\n$/, 'wrapped: adds no global');
  assert.match(script, /const trusted = \(event\) => Boolean\(event\) && event\.isTrusted === true;/, 'actions only on a trusted activation');
  assert.equal([...script.matchAll(/addEventListener\('click', \(event\) => \{ if \(trusted\(event\)/g)].length >= 6, true, 'every action handler asks trusted() first');
});

test('whole-call refusals: malformed payloads, extra fields, a foreign sender, an unknown, group or Note to Self ref: nothing written or sent', async () => {
  const p = await profileFixture({ pinned: false });
  try {
    const ref = await p.ref(ALICE), group = await p.ref('Book club'), self = await p.ref('Note to Self');
    const net = p.f.h.requests.length, puts = p.f.h.puts.length;
    for (const payload of [{}, { ref: 1 }, { ref, aci: alice }, { ref: 'f'.repeat(32) }, { ref: ref.toUpperCase() }, { ref: group }, { ref: self }]) {
      await assert.rejects(p.call('chats.profile', payload), /capability refused/, JSON.stringify(payload));
    }
    await assert.rejects(p.call('chats.profile', { ref }, 'https://example.com/'), /capability refused/, 'foreign sender');
    await p.settled('refusals');
    assert.deepEqual([p.f.h.requests.length, p.f.h.puts.length], [net, puts], 'nothing reached the relay or the store');
    assert.deepEqual(await p.phoneGets(), []);
  } finally { await p.cleanup(); }
});

test('chats.profile answers the synced username, follows a newer snapshot, and carries no identifier; a read writes and sends nothing', async () => {
  const p = await profileFixture({ pinned: false });
  try {
    const ref = await p.ref(ALICE);
    const net = p.f.h.requests.length, puts = p.f.h.puts.length;
    assert.deepEqual(await p.call('chats.profile', { ref }), { schemaVersion: 1, username: USERNAME });
    await p.settled('read');
    assert.deepEqual([p.f.h.requests.length, p.f.h.puts.length], [net, puts], 'a read is a read');
    await resnapshot(p.f, { contact: (c) => { delete c.username; return c; } });
    assert.deepEqual(await p.call('chats.profile', { ref }), { schemaVersion: 1, username: '' }, "'' once the phone no longer shares one");
    const answers = JSON.stringify(await p.call('chats.profile', { ref }));
    for (const secret of [alice, p.f.h.ctx.aci, 'conv-alice', 'aGFzaC1hbGljZS0x']) assert.equal(answers.includes(secret), false, `an answer carried ${secret}`);
  } finally { await p.cleanup(); }
});
