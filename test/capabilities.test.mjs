import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { capabilities, validateCapabilityRequest, dispatchCapability } from '../dist/main/security.js';

const entry = 'file:///app/dist/renderer/index.html';
const status = { schemaVersion: 1, boundary: 'native-stub' };
const consent = { schemaVersion: 1, optIn: false, collectingThisSession: false };
function spyBoundary(response = status) {
  const calls = [];
  const record = (answer) => (request) => { calls.push(request); return answer; };
  return { calls, handlers: { 'boundary.status': record(response), 'diagnostics.consent': record(consent),
    'diagnostics.setConsent': record(consent) } };
}
const malformed = () => {
  const polluted = Object.create({ escalate: true });
  return [['wrong type', 'status'], ['array', []], ['extra key', { bad: 1 }], ['null', null],
    ['undefined', undefined], ['number', 1], ['foreign prototype', polluted],
    ['own __proto__ key', JSON.parse('{"__proto__":{"admin":true}}')]];
};

test('the registry holds exactly the reviewed capabilities and is frozen', () => {
  // boundary.status (MSGR-12.1-DESKTOP); the diagnostics consent pair (MSGR-16.15-DESKTOP); update.status and
  // update.install (MSGR-16.17-DESKTOP); link.status and link.newCode (MSGR-12.6-DESKTOP); settings.devices and
  // unlink.confirm (MSGR-12.9-DESKTOP); idle.status (MSGR-12.10-DESKTOP); delivery.status (MSGR-12.12-DESKTOP);
  // sync.status and sync.conversation (MSGR-12.7-DESKTOP); chats.status, chats.list, chats.contact and chats.start (MSGR-13.2-DESKTOP);
  // search.run, search.result, messages.open and messages.list (MSGR-13.3-DESKTOP); chats.layout and chats.setLayout (MSGR-13.8-DESKTOP);
  // the seven chats.folder* channels (MSGR-13.4-DESKTOP); chats.requests, chats.request and chats.accept (MSGR-13.6-DESKTOP);
  // messages.send, drafts.get and drafts.set (MSGR-14.1-DESKTOP); the six attachments.* channels (MSGR-14.10-DESKTOP);
  // messages.openUrl (MSGR-14.15-DESKTOP); messages.read (MSGR-14.2-DESKTOP); typing.set and typing.status (MSGR-14.3-DESKTOP);
  // attachments.thumbnail (MSGR-14.20-DESKTOP) and attachments.image (MSGR-14.11-DESKTOP), kept beside the other attachments.* channels;
  // messages.edit (MSGR-14.6-DESKTOP), last; safety.status, safety.verify and safety.accept (MSGR-15.2-DESKTOP) after attachments.image.
  assert.deepEqual(Object.keys(capabilities),
    ['boundary.status', 'diagnostics.consent', 'diagnostics.setConsent', 'update.status', 'update.install', 'link.status', 'link.newCode',
      'settings.devices', 'unlink.confirm', 'idle.status', 'delivery.status', 'sync.status', 'sync.conversation', 'sync.conversations',
      'chats.status', 'chats.list', 'chats.contact', 'chats.start', 'search.run', 'search.result', 'messages.open', 'messages.list',
      'chats.layout', 'chats.setLayout',
      'chats.folders', 'chats.folder', 'chats.folderCreate', 'chats.folderRename', 'chats.folderReorder', 'chats.folderDelete', 'chats.folderMove',
      // MSGR-13.5-DESKTOP: the folder delete's Undo, kept beside the other chats.folder* channels.
      'chats.folderUndo',
      'chats.requests', 'chats.request', 'chats.accept', 'messages.send', 'drafts.get', 'drafts.set',
      'attachments.begin', 'attachments.append', 'attachments.send', 'attachments.pick', 'attachments.pickVideo', 'attachments.video', 'attachments.save', 'attachments.retry', 'attachments.thumbnail', 'attachments.image',
      // MSGR-14.12-DESKTOP: the inline GIF player's frames, right after the viewer's picture.
      'attachments.animation',
      'safety.status', 'safety.verify', 'safety.accept', 'messages.openUrl',
      'messages.read', 'typing.set', 'typing.status', 'messages.edit',
      // MSGR-12.13-DESKTOP: onboarding for a linked account without a username, newest last.
      'onboarding.status', 'onboarding.username', 'onboarding.claim', 'onboarding.complete',
      // MSGR-13.7-DESKTOP: the chat row menu's Pin / Unpin and Delete (this device only), newest last.
      'chats.pin', 'chats.delete', 'chats.disbandAllowed', 'chats.disband',
      // MSGR-14.16-DESKTOP: the composer's Generate preview / Remove and a stored card's text, newest last.
      'preview.generate', 'preview.cancel', 'preview.card',
      // MSGR-14.5-DESKTOP: a reaction to one live message by opaque refs.
      'messages.react',
      // MSGR-14.8-DESKTOP: pin / unpin one live message by opaque refs and a chat's pinned banner.
      'messages.pin', 'messages.pins',
      // MSGR-14.9-DESKTOP: a chat's disappearing-message timer and the default for new chats.
      'chats.timer', 'chats.setTimer', 'settings.setDefaultTimer', 'chats.report',
      // MSGR-14.7-DESKTOP: Delete for me of one message.
      'messages.delete',
      // MSGR-16.4-DESKTOP: Settings > Username, newest last.
      'username.status', 'username.check', 'username.change', 'username.copyLink', 'username.resetLink', 'chats.blockStatus', 'chats.block', 'chats.unblock',
      // MSGR-16.12-DESKTOP: Settings > Help and About (the version and a fixed named link), newest last.
      'about.status', 'about.openLink',
      // MSGR-16.9-DESKTOP: Settings > Secure backups, the phone-synced status, read-only (the only backup channel).
      'backups.status',
      // MSGR-16.5-DESKTOP: this computer's System / Light / Dark appearance (a mode word only, never synced).
      'appearance.status', 'appearance.set',
      // MSGR-14.24-DESKTOP: received voice-note playback controls by opaque refs.
      'voice.play', 'voice.pause', 'voice.setSpeed', 'voice.stop', 'voice.status',
      'voice.recordStatus', 'voice.recordList', 'voice.recordDevice', 'voice.recordChoose',
      'voice.recordStart', 'voice.recordStop', 'voice.recordCancel', 'voice.recordSend',
      // MSGR-23.4-DESKTOP: the Stories rail entry's list and the local Settings > Privacy Stories switch, newest last.
      'stories.status', 'stories.list', 'stories.setEnabled',
      // MSGR-23.20-DESKTOP: posting a text story to My story, right after them.
      'stories.post',
      'stories.postMedia',
      'stories.ownMedia',
      // MSGR-23.22-DESKTOP: the custom lists a story can go to (list / row, candidates / row, save), right after it.
      'stories.customLists', 'stories.customList', 'stories.listCandidates', 'stories.listCandidate', 'stories.createList', 'stories.groupAudiences', 'stories.groupAudience',
      // MSGR-16.1-DESKTOP: the Privacy screen's four effective settings and one change, newest last.
      'privacy.status', 'privacy.set',
      // MSGR-19.6-DESKTOP: the next in-window reaction notification (title, body, opaque row ref).
      'notify.next', 'profiles.view',
      // MSGR-15.1-DESKTOP: the own-profile editor's prefill, main-process picker and publish, newest last.
      'profiles.editView', 'profiles.editSave', 'profiles.pickPicture',
      // MSGR-15.3-DESKTOP: create a group of picker contacts and a group chat's info / edit, newest last.
      'groups.create', 'groups.info', 'groups.pickPicture', 'groups.edit',
      // MSGR-15.4-DESKTOP: a group's roster rows, admin-only role / removal / permission changes and Leave, newest last.
      'groups.members', 'groups.setRole', 'groups.remove', 'groups.setPermission', 'groups.leave',
      // MSGR-33.5-DESKTOP: an admin's Disband group, newest last.
      'groups.disband',
      // MSGR-15.6-DESKTOP: Add members' people and Confirm, newest last.
      'groups.addCandidates', 'groups.addMembers',
      // MSGR-15.9-DESKTOP: voice calls (call-security.ts shapes, call-boundary.ts).
      'call.status', 'call.place', 'call.accept', 'call.end', 'call.mute', 'call.peer',
      // MSGR-15.14-DESKTOP: Settings > Calls' device lists, the in-context ask and the explicit choice, newest last.
      'calls.devices', 'calls.device', 'calls.allow', 'calls.choose']);
  assert.deepEqual(capabilities['diagnostics.setConsent'].request, { optIn: 'boolean' });
  assert.deepEqual(capabilities['diagnostics.consent'].request, {});
  for (const channel of ['diagnostics.consent', 'diagnostics.setConsent']) {
    assert.deepEqual(capabilities[channel].response, { schemaVersion: 'number', optIn: 'boolean', collectingThisSession: 'boolean' });
  }
  assert.equal(Object.isFrozen(capabilities), true);
  for (const spec of Object.values(capabilities)) {
    assert.equal(Object.isFrozen(spec), true);
    assert.equal(Object.isFrozen(spec.request), true); assert.equal(Object.isFrozen(spec.response), true);
  }
});
test('no capability carries key material or a registration/recovery surface', () => {
  for (const [channel, spec] of Object.entries(capabilities)) {
    assert.doesNotMatch(channel, /regist|recover|key|secret|seed|identity|private/i);
    for (const field of [...Object.keys(spec.request), ...Object.keys(spec.response)]) {
      assert.doesNotMatch(field, /key|secret|seed|prekey|identity|private|password|pin/i, `${channel}.${field}`);
    }
  }
});
test('a well-formed reviewed request validates to its typed request', () => {
  assert.deepEqual(validateCapabilityRequest('boundary.status', {}), { ok: true, channel: 'boundary.status', request: {} });
  assert.deepEqual(validateCapabilityRequest('boundary.status', Object.create(null)).ok, true);
  assert.deepEqual(validateCapabilityRequest('diagnostics.consent', {}), { ok: true, channel: 'diagnostics.consent', request: {} });
});
test('the validated request is a fresh copy of exactly the spec\'d fields (the handler sees the payload, nothing more)', () => {
  const payload = { optIn: true };
  const verdict = validateCapabilityRequest('diagnostics.setConsent', payload);
  assert.deepEqual(verdict, { ok: true, channel: 'diagnostics.setConsent', request: { optIn: true } });
  assert.notEqual(verdict.request, payload);
  assert.equal(Object.getPrototypeOf(verdict.request), Object.prototype);
});
test('malformed diagnostics.setConsent payloads fail closed', () => {
  const accessor = Object.defineProperty({}, 'optIn', { enumerable: true, get: () => true });
  for (const [name, payload] of [...malformed(), ['string optIn', { optIn: 'yes' }], ['numeric optIn', { optIn: 1 }],
    ['missing optIn', {}], ['extra key', { optIn: true, upload: true }], ['accessor optIn', accessor],
    ['inherited optIn', Object.create({ optIn: true })], ['own __proto__ optIn', JSON.parse('{"__proto__":{"optIn":true}}')]]) {
    assert.deepEqual(validateCapabilityRequest('diagnostics.setConsent', payload), { ok: false, reason: 'malformed-request' }, name);
  }
});
test('unknown capabilities fail closed', () => {
  for (const channel of ['unknown.cap', 'register', 'recoveryKey.restore', '', 'toString', '__proto__', 'constructor', 1, null, undefined]) {
    assert.deepEqual(validateCapabilityRequest(channel, {}), { ok: false, reason: 'unknown-capability' }, String(channel));
  }
});
test('malformed payloads for a known capability fail closed', () => {
  for (const [name, payload] of malformed()) {
    assert.deepEqual(validateCapabilityRequest('boundary.status', payload), { ok: false, reason: 'malformed-request' }, name);
  }
});
test('the dispatcher reaches the boundary only for a validated request and returns its exact schema', async () => {
  const spy = spyBoundary();
  assert.deepEqual(await dispatchCapability(spy.handlers, { senderUrl: entry, entrypoint: entry, channel: 'boundary.status', payload: {} }), status);
  assert.equal(spy.calls.length, 1);
});
test('the boundary is never called for a refused request', async () => {
  const spy = spyBoundary();
  const refused = [...malformed().map(([name, payload]) => [name, entry, 'boundary.status', payload]),
    ['unknown channel', entry, 'unknown.cap', {}], ['foreign sender', 'https://example.com/', 'boundary.status', {}],
    ['other local file', 'file:///etc/passwd', 'boundary.status', {}], ['entrypoint with query', entry + '?x=1', 'boundary.status', {}]];
  for (const [name, senderUrl, channel, payload] of refused) {
    await assert.rejects(dispatchCapability(spy.handlers, { senderUrl, entrypoint: entry, channel, payload }), /capability refused/, name);
  }
  assert.equal(spy.calls.length, 0);
});
test('a boundary response outside the reviewed schema never reaches the renderer', async () => {
  for (const response of [{ ...status, identityKey: 'AAAA' }, { schemaVersion: '1', boundary: 'native-stub' }, { schemaVersion: 1 }, null]) {
    await assert.rejects(dispatchCapability(spyBoundary(response).handlers,
      { senderUrl: entry, entrypoint: entry, channel: 'boundary.status', payload: {} }), /capability refused/);
  }
});
test('recording requests accept opaque references and bounded device indices and revisions', () => {
  const ref = 'abcd'.repeat(8);
  for (const [channel, field, accepted, refused] of [
    ['voice.recordStart', 'chatRef', [ref], ['', 'chat-name', ref.toUpperCase()]],
    ['voice.recordChoose', 'ref', ['', ref], ['system-default', 'raw-device-id', ref + '0']],
    ['voice.recordDevice', 'index', [0, 31], [-1, 32, 0.5]],
    ['voice.recordStatus', 'revision', [-1, 0, 42], [-2, Infinity, 0.5]],
  ]) {
    for (const value of accepted) assert.ok(validateCapabilityRequest(channel, { [field]: value }).ok, channel);
    for (const value of refused) assert.equal(validateCapabilityRequest(channel, { [field]: value }).ok, false, channel);
  }
});
test('recording status and device replies reject private fields and out-of-contract values', async () => {
  const status = { schemaVersion: 1, state: 'idle', elapsed: 0, devices: 1, device: 0, limit: false, revision: 1 };
  const device = { schemaVersion: 1, found: true, ref: 'ab'.repeat(16), label: 'Microphone', selected: true };
  for (const [channel, payload, valid, changes] of [
    ['voice.recordStatus', { revision: -1 }, status, [{ rawDeviceId: 'private' }, { elapsed: 600001 },
      { device: 1 }, { device: -3 }, { devices: 33 }, { revision: 0.5 }, { state: 'unknown' }, { limit: 1 }]],
    ['voice.recordDevice', { index: 0 }, device, [{ bytes: new Uint8Array(1) }, { ref: 'raw-device-id' },
      { label: 'x'.repeat(97) }, { label: 'Mic\nname' }, { found: false }, { selected: 'yes' }]],
    ['voice.recordList', {}, { ...status, entries: [device], refreshed: true }, [{ entries: Array(33).fill(device) },
      { entries: [{ ...device, id: 'private' }] }, { entries: [{ ...device, label: 'Mic\nname' }] }, { refreshed: false }]],
  ]) {
    const read = (reply) => dispatchCapability({ [channel]: () => reply },
      { senderUrl: entry, entrypoint: entry, channel, payload });
    assert.deepEqual(await read(valid), valid);
    for (const change of changes) await assert.rejects(read({ ...valid, ...change }), /capability refused/);
  }
});
test('the sandboxed preload bridges exactly the registry channels', async () => {
  const source = await readFile(new URL('../src/preload/preload.cjs', import.meta.url), 'utf8');
  const list = source.match(/const channels = Object\.freeze\((\[[^\]]*\])\);/);
  assert.ok(list, 'preload declares its frozen channel list');
  assert.deepEqual(JSON.parse(list[1].replaceAll("'", '"')), Object.keys(capabilities));
  assert.match(source, /exposeInMainWorld\('msgr', Object\.freeze\(\{ invoke:/);
  // The microphone-opening channels stay off the generic bridge (preload-owned trusted listeners only; MSGR-14.13 / MSGR-15.9).
  assert.match(source, /const trustedOnly = Object\.freeze\(\['voice\.recordStart', 'call\.place', 'call\.accept'\]\);/);
  assert.match(source, /&& !trustedOnly\.includes\(channel\)/);
  assert.doesNotMatch(source, /ipcRenderer\.(send|on|once|sendSync|postMessage)\b/);
});
