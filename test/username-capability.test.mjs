// MSGR-16.4-DESKTOP: the registry, preload and main.ts composition pins of the five username.* channels, whole-call refusals
// through the production dispatcher, and AC2's named regression "copy actions never expose device credentials": the exact
// string the injected clipboard port receives, and every capability answer, byte-scanned for this device's password, its Basic
// auth material, the aci / device id pair and the reservation token. The scanner is proven RED first on a planted canary (the
// repo's canary-first convention). The real OS clipboard is attended evidence, recorded incomplete, never passed here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as boundaryModule from '../dist/main/username-boundary.js';
import { capabilities } from '../dist/main/security.js';
import { auth, ownAci, usernameFixture } from './fixtures/username/state.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const refused = /capability refused/;
const channels = ['username.status', 'username.check', 'username.change', 'username.copyLink', 'username.resetLink'];
/** Every way the device credentials could leak into a string. */
const credentialNeedles = (token) => [auth.password, auth.username, ownAci, `${auth.username}:${auth.password}`,
  Buffer.from(`${auth.username}:${auth.password}`).toString('base64'), 'Basic ', ...(token ? [token] : [])];
const leaks = (text, token) => credentialNeedles(token).filter((needle) => text.includes(needle));

test('the registry gains exactly the five username.* channels, newest last: closed flat schemas, no key, aci, id or token field', () => {
  assert.deepEqual(Object.keys(capabilities).slice(-15, -10), channels); // MSGR-15.18-DESKTOP appended profiles.* last
  assert.deepEqual(capabilities['username.status'], { request: {}, response: { schemaVersion: 'number', state: 'string', nickname: 'string', suffix: 'string', link: 'string', qr: 'string' } });
  assert.deepEqual(capabilities['username.check'], { request: { nickname: 'string' }, response: { schemaVersion: 'number', state: 'string', username: 'string' } });
  assert.deepEqual(capabilities['username.change'], { request: { username: 'string' }, response: { schemaVersion: 'number', state: 'string', username: 'string' } });
  assert.deepEqual(capabilities['username.copyLink'], { request: {}, response: { schemaVersion: 'number', copied: 'boolean' } }, 'Copy answers a flag, never the text');
  assert.deepEqual(capabilities['username.resetLink'], { request: {}, response: { schemaVersion: 'number', state: 'string' } });
  for (const c of channels) for (const field of [...Object.keys(capabilities[c].request), ...Object.keys(capabilities[c].response)]) {
    assert.doesNotMatch(field, /aci|device|token|password|auth|key|id$/i, `${c}.${field}`);
  }
  assert.deepEqual(Object.keys(boundaryModule), ['usernameBoundary']);
});

test('the preload bridges the five channels; main.ts composes the boundary and gives the clipboard to the main process only', async () => {
  const preload = await read('src/preload/preload.cjs'), main = await read('src/main/main.ts'), security = await read('src/main/security.ts');
  for (const channel of channels) assert.match(preload, new RegExp(`'${channel.replace('.', '\\.')}'`));
  assert.match(main, /\.\.\.usernameBoundary\(\(\) => usernamesSettings\)/);
  assert.match(main, /clipboard: \{ writeText: \(text\) => clipboard\.writeText\(text\)/, 'the Electron clipboard is used in main');
  assert.match(security, /export function permissionDecision\(\): false \{ return false; \}/, 'the renderer still gets no clipboard (or any) permission');
  const renderer = await read('src/renderer/username.js');
  assert.doesNotMatch(renderer, /navigator\.clipboard|execCommand|clipboardData/, 'the renderer never touches a clipboard itself');
  for (const channel of channels) assert.match(renderer, new RegExp(`invoke\\('${channel.replace('.', '\\.')}'`));
  // The link is composed ONLY from the stored record: username.ts never reads the device credentials.
  assert.doesNotMatch(await read('src/main/username.ts'), /deviceAuth|password|identityKey/);
});

test('whole-call refusals: missing, extra, mistyped fields and a foreign sender never reach the service', async (t) => {
  const f = await usernameFixture(t);
  try {
    const bad = [['username.status', { x: 1 }], ['username.check', {}], ['username.check', { nickname: 1 }], ['username.check', { nickname: 'a', aci: ownAci }],
      ['username.change', {}], ['username.change', { username: ['rowan.42'] }], ['username.copyLink', { text: 'x' }], ['username.resetLink', { linkId: 'x' }]];
    for (const [channel, payload] of bad) await assert.rejects(f.call(channel, payload), refused, `${channel} ${JSON.stringify(payload)}`);
    await assert.rejects(f.call('username.copyLink', {}, 'https://example.com/'), refused, 'foreign sender');
    assert.deepEqual([f.relay.requests.length, f.clipboard.writes.length], [0, 0], 'nothing sent, nothing copied');
  } finally { await f.close(); }
});

test('AC2 R2 copy never exposes device credentials: the scanner is red on a planted canary first, then the clipboard string and every answer are clean', async (t) => {
  // Canary first: a link that DID carry the Basic credentials must be caught, or the clean result below proves nothing.
  const planted = `https://msgr.example/u/#${'0'.repeat(32)}.${Buffer.from(`${auth.username}:${auth.password}`).toString('base64url')}${auth.password}`;
  assert.notDeepEqual(leaks(planted), [], 'the scanner catches a planted credential');
  const f = await usernameFixture(t);
  try {
    await f.call('username.status'); await f.service.settled();
    const check = await f.call('username.check', { nickname: 'rowan' });
    await f.call('username.change', { username: check.username });
    // The reservation token the relay answered (it travels only in the confirm body, never back to the renderer).
    const token = JSON.parse(f.relay.requests.find((r) => r.path === '/v1/accounts/username/confirm').body).reservationToken;
    assert.equal(typeof token, 'string');
    assert.deepEqual(await f.call('username.copyLink'), { schemaVersion: 1, copied: true });
    assert.equal(f.clipboard.writes.length, 1);
    assert.match(f.clipboard.writes[0], /^https:\/\/msgr\.example\/u\/#[0-9a-f]{32}\.[A-Za-z0-9_-]{43}$/, 'only the opaque link');
    assert.deepEqual(leaks(f.clipboard.writes[0], token), [], 'no credential in what was copied');
    assert.deepEqual(leaks(f.answers.join('\n'), token), [], 'no credential in any answer the renderer got');
    assert.ok(f.relay.requests.some((r) => r.user === auth.username), 'control: the credentials did reach the relay (in the auth header only)');
  } finally { await f.close(); }
});
