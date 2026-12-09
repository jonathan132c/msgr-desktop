// MSGR-12.13-DESKTOP: the four onboarding channels as a reviewed, typed boundary: the registry entries, the preload channel
// list, the handler table main.ts composes, the renderer's call sites, whole-call refusals through the production dispatcher,
// and that no answer carries an identifier, reservation token or key (byte scan over every answer of a full flow).
// MSGR-16.5-DESKTOP appended appearance.* last; the registry tail offsets below include both new channels.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { onboardingBoundary } from '../dist/main/onboarding-boundary.js';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { usernameStub } from './fixtures/onboarding/onboarding-ui.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const entry = 'file:///app/dist/renderer/index.html';
const channels = ['onboarding.status', 'onboarding.username', 'onboarding.claim', 'onboarding.complete'];

/** A controlled onboarding service at the username step (the boundary only relays; onboarding.test.mjs pins the service). */
function fakeService() {
  const calls = [];
  const service = { status: () => ({ state: 'onboarding', step: 'username' }),
    check: async (nickname) => { calls.push(['check', nickname]); return nickname === 'rowan' ? { state: 'available', username: 'rowan.42' } : { state: 'unavailable', username: '' }; },
    claim: async (username) => { calls.push(['claim', username]); if (username !== 'rowan.42') throw new Error('onboarding refused'); return 'claimed'; },
    complete: async () => { calls.push(['complete']); return true; }, settled: async () => {} };
  return { calls, service };
}

test('the registry carries exactly the four reviewed onboarding channels and their typed fields', () => {
  assert.deepEqual(Object.keys(capabilities).filter((c) => c.startsWith('onboarding.')), channels);
  assert.deepEqual(Object.keys(capabilities).slice(-71, -67), channels, 'followed only by MSGR-13.7-DESKTOP chats.pin / chats.delete, then MSGR-14.16-DESKTOP preview.*, then MSGR-14.5-DESKTOP messages.react, then MSGR-14.8-DESKTOP messages.pin / messages.pins, then MSGR-14.9-DESKTOP\'s three timer channels, then MSGR-15.8-DESKTOP chats.report, then MSGR-14.7-DESKTOP messages.delete, then MSGR-16.4-DESKTOP username.*');
  assert.deepEqual(capabilities['onboarding.status'], { request: {}, response: { schemaVersion: 'number', state: 'string', step: 'string' } });
  assert.deepEqual(capabilities['onboarding.username'], { request: { nickname: 'string' }, response: { schemaVersion: 'number', state: 'string', username: 'string' } });
  assert.deepEqual(capabilities['onboarding.claim'], { request: { username: 'string' }, response: { schemaVersion: 'number', state: 'string' } });
  assert.deepEqual(capabilities['onboarding.complete'], { request: {}, response: { schemaVersion: 'number', done: 'boolean' } });
});

test('the preload bridges the four channels; main.ts serves the onboarding table; onboarding.js invokes only them', async () => {
  const preload = await read('src/preload/preload.cjs'), main = await read('src/main/main.ts'), script = await read('src/renderer/onboarding.js');
  for (const c of channels) assert.match(preload, new RegExp(`'${c.replace('.', '\\.')}'`));
  assert.match(main, /\.\.\.onboardingBoundary\(\(\) => onboarding\)/, 'main.ts serves the onboarding table');
  assert.match(main, /httpsUsernames\(observingCompat\(httpsAuthed\(server\.origin/, 'the production client rides device auth on the configured origin');
  assert.deepEqual([...new Set([...script.matchAll(/bridge\.invoke\('([^']+)'/g)].map((m) => m[1]))].sort(), [...channels].sort(),
    'the renderer calls every onboarding channel (the signal: none of them is dormant) and nothing else');
  assert.doesNotMatch(script, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|fetch\(|XMLHttpRequest|WebSocket|localStorage|contacts\.|navigator\./);
  assert.match(script, /^'use strict';\n/); assert.match(script, /\n\(\(\) => \{\n[\s\S]*\n\}\)\(\);\n$/, 'wrapped: adds no global');
});

test('requests reach the service only well-formed; a refused claim refuses the whole call', async () => {
  const { calls, service } = fakeService();
  const handlers = onboardingBoundary(() => service);
  const call = (channel, payload, senderUrl = entry) => dispatchCapability(handlers, { senderUrl, entrypoint: entry, channel, payload });
  assert.deepEqual(await call('onboarding.status', {}), { schemaVersion: 1, state: 'onboarding', step: 'username' });
  assert.deepEqual(await call('onboarding.username', { nickname: 'rowan' }), { schemaVersion: 1, state: 'available', username: 'rowan.42' });
  for (const [channel, payload] of [['onboarding.username', {}], ['onboarding.username', { nickname: 1 }], ['onboarding.username', { nickname: 'a', extra: true }],
    ['onboarding.claim', { username: null }], ['onboarding.complete', { force: true }], ['onboarding.status', null], ['onboarding.register', {}]]) {
    await assert.rejects(call(channel, payload), /capability refused/, `${channel} ${JSON.stringify(payload)}`);
  }
  await assert.rejects(call('onboarding.status', {}, 'https://example.com/'), /capability refused/, 'a foreign sender');
  await assert.rejects(call('onboarding.claim', { username: 'mallory.01' }), /capability refused/, 'a claim the service refuses is refused whole, without detail');
  assert.deepEqual(await call('onboarding.claim', { username: 'rowan.42' }), { schemaVersion: 1, state: 'claimed' });
  assert.deepEqual(await call('onboarding.complete', {}), { schemaVersion: 1, done: true });
  assert.deepEqual(calls, [['check', 'rowan'], ['claim', 'mallory.01'], ['claim', 'rowan.42'], ['complete']], 'malformed requests never reached the service');
});

test('no answer carries an aci, reservation token, credential or key', async () => {
  const { service } = fakeService();
  const stub = usernameStub();
  const tokenSeen = (await stub.reserve('rowan')).token;
  const handlers = onboardingBoundary(() => service);
  const answers = [];
  for (const [channel, payload] of [['onboarding.status', {}], ['onboarding.username', { nickname: 'rowan' }], ['onboarding.claim', { username: 'rowan.42' }], ['onboarding.complete', {}]]) {
    answers.push(JSON.stringify(await dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload })));
  }
  const bytes = answers.join('\n');
  assert.doesNotMatch(bytes, /[0-9a-f]{8}-[0-9a-f]{4}-|token|password|key|aci/i);
  assert.equal(bytes.includes(tokenSeen), false);
});
