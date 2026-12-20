// MSGR-6.15-DESKTOP: groups.avatar through the PRODUCTION dispatcher (security.ts dispatchCapability over groups-security.ts): the reviewed
// request / response shapes and bounds, a ready photo only as 1..160 px with exact RGBA, every other state wholly empty, and no
// identifier of the group in any answer. The handler here answers what a hostile or buggy main-side service could.
import test from 'node:test';
import assert from 'node:assert/strict';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { groupsBoundary } from '../dist/main/groups-boundary.js';
import { entrypoint } from './fixtures/messages/harness.mjs';

const refused = /capability refused/, REF = 'ab'.repeat(16);
const rgba = (w, h) => Buffer.alloc(w * h * 4, 7).toString('base64');
const ready = (w, h, extra = {}) => ({ schemaVersion: 1, found: true, state: 'ready', width: w, height: h, rgba: rgba(w, h), stamp: '0123456789abcdef', ...extra });
const empty = (state, extra = {}) => ({ schemaVersion: 1, found: true, state, width: 0, height: 0, rgba: '', stamp: '', ...extra });
// MSGR-11.280-DESKTOP: the request carries the painted stamp ('' or 16 hex), so every payload below names one.
const ask = (answer, payload = { ref: REF, stamp: '' }) => dispatchCapability({ 'groups.avatar': async () => answer }, { senderUrl: entrypoint, entrypoint, channel: 'groups.avatar', payload });

test('MSGR-6.15 the registry holds groups.avatar with its exact reviewed shape', () => {
  assert.deepEqual(capabilities['groups.avatar'], { request: { ref: 'string', stamp: 'string' }, response: { schemaVersion: 'number', found: 'boolean', state: 'string', width: 'number',
    height: 'number', rgba: 'string', stamp: 'string' } });
  assert.deepEqual(capabilities['groups.pickPicture'], { request: {}, response: { schemaVersion: 'number', state: 'string' } });
});

test('MSGR-6.15 a valid answer is accepted: a ready photo within 160 px, each other state wholly empty, found:false none', async () => {
  for (const [w, h] of [[1, 1], [160, 160], [160, 90], [3, 7]]) assert.deepEqual(await ask(ready(w, h)), ready(w, h));
  for (const state of ['none', 'protected', 'transport', 'decrypt', 'failed']) assert.deepEqual(await ask(empty(state)), empty(state));
  assert.deepEqual(await ask(empty('none', { found: false })), empty('none', { found: false }));
});

test('MSGR-6.15 a malformed or out-of-bounds answer is refused whole', async () => {
  const bad = [ready(161, 1), ready(1, 161), ready(0, 0, { rgba: '' }), ready(2, 2, { rgba: rgba(2, 1) }), ready(2, 2, { rgba: `${rgba(2, 2)}A` }),
    ready(2, 2, { rgba: `${rgba(2, 2).slice(0, -2)}!!` }), ready(2, 2, { stamp: '' }), ready(2, 2, { stamp: 'ABCDEF0123456789' }), ready(2, 2, { stamp: '0123456789abcde' }),
    ready(1.5, 2), ready(2, 2, { state: 'maybe' }), ready(2, 2, { schemaVersion: 2 }), ready(2, 2, { extra: 1 }),
    empty('none', { width: 1 }), empty('none', { rgba: rgba(1, 1) }), empty('protected', { stamp: '0123456789abcdef' }), empty('transport', { height: 2 }),
    empty('none', { found: false, width: 2, height: 2, rgba: rgba(2, 2), stamp: '0123456789abcdef' }), empty('ready', { found: false }), empty('transport', { found: false }), { ...ready(2, 2), found: 'yes' }];
  for (const answer of bad) await assert.rejects(ask(answer), refused, JSON.stringify(answer).slice(0, 120));
});

test('MSGR-6.15 a malformed ref or an extra request field is refused before the handler runs; the boundary answers an unlinked computer found:false none', async () => {
  let ran = 0;
  const run = (payload) => dispatchCapability({ 'groups.avatar': async () => { ran++; return empty('none', { found: false }); } }, { senderUrl: entrypoint, entrypoint, channel: 'groups.avatar', payload });
  const stamp = '';
  for (const payload of [{}, { stamp }, { ref: '', stamp }, { ref: 'AB'.repeat(16), stamp }, { ref: 'ab'.repeat(15), stamp }, { ref: `${REF} `, stamp }, { ref: 7, stamp }, { ref: REF, stamp, extra: 1 },
    { ref: REF }, { ref: REF, stamp: 'ABCDEF0123456789' }, { ref: REF, stamp: '0123456789abcde' }, { ref: REF, stamp: 7 }]) await assert.rejects(run(payload), refused, JSON.stringify(payload));
  assert.equal(ran, 0);
  await assert.rejects(dispatchCapability({ 'groups.avatar': async () => empty('none') }, { senderUrl: 'https://example.com/', entrypoint, channel: 'groups.avatar', payload: { ref: REF, stamp } }), refused, 'foreign sender');
  const unlinked = groupsBoundary(() => null);
  assert.deepEqual(await dispatchCapability(unlinked, { senderUrl: entrypoint, entrypoint, channel: 'groups.avatar', payload: { ref: REF, stamp } }), empty('none', { found: false }));
  assert.deepEqual(await dispatchCapability(unlinked, { senderUrl: entrypoint, entrypoint, channel: 'groups.avatar', payload: { ref: REF, stamp: '0123456789abcdef' } }), empty('none', { found: false }));
  await assert.rejects(dispatchCapability(unlinked, { senderUrl: entrypoint, entrypoint, channel: 'groups.avatar', payload: { ref: 'nope', stamp } }), refused);
});
