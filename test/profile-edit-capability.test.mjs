// MSGR-15.1-DESKTOP AC3: the own-profile editor's typed boundary keeps the renderer without file or network authority: the
// three channels are in the registry and the preload's allow-list, off-schema requests and responses are refused whole before
// any handler / renderer sees them, and no response ever carries a key, ciphertext, aci, path, URL, avatarKey or picture byte.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { capabilities, dispatchCapability, validateCapabilityRequest } from '../dist/main/security.js';
import { profileEditBoundary } from '../dist/main/profile-edit-boundary.js';
import { jpegFixture } from './fixtures/attachments/exif-fixtures.mjs';
import { profileEditFixture } from './fixtures/profile-edit/harness.mjs';
import { objectsOrigin } from './fixtures/profile-edit/relay.mjs';

const entry = 'file:///app/index.html';
const channels = ['profiles.editView', 'profiles.editSave', 'profiles.pickPicture'];

test('MSGR-15.1 AC3: the registry and the sandboxed preload carry exactly the three editor channels, with exact schemas', async () => {
  const preload = await readFile(new URL('../src/preload/preload.cjs', import.meta.url), 'utf8');
  for (const channel of channels) { assert.ok(Object.hasOwn(capabilities, channel), channel); assert.match(preload, new RegExp(`'${channel.replace('.', '\\.')}'`)); }
  assert.deepEqual(capabilities['profiles.editSave'].request, { name: 'string', about: 'string', picture: 'string' });
  assert.deepEqual(capabilities['profiles.editView'].request, {}); assert.deepEqual(capabilities['profiles.pickPicture'].request, {});
  assert.deepEqual(capabilities['profiles.editView'].response, { schemaVersion: 'number', state: 'string', name: 'string', about: 'string', picture: 'string' });
  assert.deepEqual(capabilities['profiles.pickPicture'].response, { schemaVersion: 'number', state: 'string' });
});

test('MSGR-15.1 AC3: off-schema requests are refused whole before the editor runs', async () => {
  let ran = 0;
  const handlers = profileEditBoundary(() => ({ view: () => { ran++; return { state: 'unavailable', name: '', about: '', picture: 'none' }; },
    pickPicture: async () => { ran++; return 'none'; }, save: async () => { ran++; return 'saved'; } }));
  const call = (channel, payload, senderUrl = entry) => dispatchCapability(handlers, { entrypoint: entry, senderUrl, channel, payload });
  for (const payload of [{ name: 'A', about: '' }, { name: 'A', about: '', picture: 'keep', path: '/etc/passwd' }, { name: 1, about: '', picture: 'keep' },
    { name: 'A', about: '', picture: 'https://x.example' }, { name: 'a'.repeat(4097), about: '', picture: 'keep' }, { name: 'A', about: 'b'.repeat(4097), picture: 'keep' }]) {
    assert.equal(validateCapabilityRequest('profiles.editSave', payload).ok, false, JSON.stringify(payload).slice(0, 60));
    await assert.rejects(call('profiles.editSave', payload), /capability refused/);
  }
  await assert.rejects(call('profiles.pickPicture', { path: '/tmp/x.jpg' }), /capability refused/);
  await assert.rejects(call('profiles.editView', {}, 'https://evil.example/'), /capability refused/);
  assert.equal(ran, 0);
  assert.deepEqual(await call('profiles.editSave', { name: 'a'.repeat(4096), about: '', picture: 'remove' }), { schemaVersion: 1, state: 'saved' }, 'the IPC bound is a size bound only');
});

test('MSGR-15.1 AC3: a handler answer off the closed words, or carrying anything more, never reaches the renderer', async () => {
  for (const [view, pick, save] of [
    [{ state: 'ready', name: 'A', about: '', picture: '/home/me/photo.jpg' }, 'picked', 'saved'],
    [{ state: 'unavailable', name: 'Leaked', about: '', picture: 'none' }, 'https://objects.example', 'avatars/x'],
  ]) {
    const handlers = profileEditBoundary(() => ({ view: () => view, pickPicture: async () => pick, save: async () => save }));
    await assert.rejects(dispatchCapability(handlers, { entrypoint: entry, senderUrl: entry, channel: 'profiles.editView', payload: {} }), /capability refused/);
  }
  const handlers = profileEditBoundary(() => ({ view: () => ({ state: 'ready', name: '', about: '', picture: 'none', avatarKey: 'k' }), pickPicture: async () => 'avatars/x', save: async () => 'ok' }));
  for (const channel of channels) {
    const payload = channel === 'profiles.editSave' ? { name: 'A', about: '', picture: 'keep' } : {};
    await assert.rejects(dispatchCapability(handlers, { entrypoint: entry, senderUrl: entry, channel, payload }), /capability refused/, channel);
  }
});

test('MSGR-15.1 AC3: through a whole pick + publish, no answer names a path, URL, aci, avatarKey, key or ciphertext', async () => {
  const x = await profileEditFixture();
  try {
    const answers = [];
    const ask = async (channel, payload) => { const a = await x.call(channel, payload); answers.push(a); return a; };
    const path = await x.choose('private-portrait.jpg', jpegFixture({ metadata: true }));
    await ask('profiles.editView', {});
    assert.equal((await ask('profiles.pickPicture', {})).state, 'picked');
    assert.equal((await ask('profiles.editSave', { name: 'Rowan', about: 'About', picture: 'new' })).state, 'saved');
    await ask('profiles.editView', {});
    const put = JSON.parse(x.relay.writes().at(-1).body.toString('utf8'));
    const text = JSON.stringify(answers), key = x.h.ctx.profileKey();
    for (const secret of [path, 'private-portrait', objectsOrigin, 'avatars/', x.aci, put.avatarKey, put.nameCiphertext, put.aboutCiphertext, key.toString('base64')]) {
      assert.equal(text.includes(secret), false, `no "${String(secret).slice(0, 16)}" crosses`);
    }
    key.fill(0);
  } finally { await x.cleanup(); }
});
