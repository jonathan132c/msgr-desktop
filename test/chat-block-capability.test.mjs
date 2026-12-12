// MSGR-15.7-DESKTOP: the registry, preload and composition pins of chats.blockStatus / chats.block / chats.unblock, their
// whole-call refusals through the production dispatcher (forged IPC never reaches the service or the server), the production
// block-list client's answer mapping over its injected request seam, and the source pins that keep the service's outward
// ports the server client and the account sync's emit (never the peer), with block.js the renderer's only caller.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as boundaryModule from '../dist/main/chat-block-boundary.js';
import * as portsModule from '../dist/main/chat-block-ports.js';
import * as serviceModule from '../dist/main/chat-block.js';
import { capabilities } from '../dist/main/security.js';
import { blockFixture, refs } from './fixtures/block/state.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const refused = /capability refused/;
const channels = ['chats.blockStatus', 'chats.block', 'chats.unblock'];
const PEER = '55555555-5555-4555-8555-555555555555';

test('the registry gains exactly the three block channels, newest last: a row ref in; flags and a state word out; no id, aci or key field', () => {
  // MSGR-16.12-DESKTOP appended about.status / about.openLink after them, then MSGR-16.9-DESKTOP backups.status, then MSGR-16.5-DESKTOP appearance.status / appearance.set, then MSGR-14.24-DESKTOP voice.*, then MSGR-23.4-DESKTOP stories.*, then MSGR-16.1-DESKTOP privacy.*, then MSGR-19.6-DESKTOP notify.next.
  // MSGR-15.3-DESKTOP appended groups.create / groups.info / groups.pickPicture / groups.edit after them.
  assert.deepEqual(Object.keys(capabilities).slice(-63, -60), channels);
  assert.deepEqual(Object.keys(capabilities).slice(-60, -22), ['about.status', 'about.openLink', 'backups.status', 'appearance.status', 'appearance.set', 'voice.play', 'voice.pause', 'voice.setSpeed', 'voice.stop', 'voice.status', 'voice.recordStatus', 'voice.recordList', 'voice.recordDevice', 'voice.recordChoose', 'voice.recordStart', 'voice.recordStop', 'voice.recordCancel', 'voice.recordSend',
    'stories.status', 'stories.list', 'stories.setEnabled', 'stories.post', 'stories.postMedia', 'stories.ownMedia', 'stories.customLists', 'stories.customList', 'stories.listCandidates', 'stories.listCandidate', 'stories.createList', 'stories.groupAudiences', 'stories.groupAudience', 'privacy.status', 'privacy.set', 'notify.next', 'profiles.view',
    'profiles.editView', 'profiles.editSave', 'profiles.pickPicture']);
  assert.deepEqual(capabilities['chats.blockStatus'], { request: { ref: 'string' }, response: { schemaVersion: 'number', known: 'boolean', blocked: 'boolean' } });
  for (const c of ['chats.block', 'chats.unblock']) assert.deepEqual(capabilities[c], { request: { ref: 'string' }, response: { schemaVersion: 'number', done: 'boolean', state: 'string' } });
  assert.deepEqual(Object.keys(boundaryModule), ['chatBlockBoundary']);
  assert.deepEqual(Object.keys(serviceModule), ['createChatBlock']);
  assert.deepEqual(Object.keys(portsModule).sort(), ['blocksPath', 'blocksResponseLimit', 'httpsChatBlocks']);
});

test('the preload bridges the three channels; main.ts composes the service over the production client and emit, and the boundary into the one table', async () => {
  const preload = await read('src/preload/preload.cjs'), main = await read('src/main/main.ts');
  // MSGR-16.5-DESKTOP appended appearance.*, then MSGR-14.24-DESKTOP voice.*, then MSGR-23.4-DESKTOP the three stories.* channels, then MSGR-16.1-DESKTOP privacy.*, then MSGR-19.6-DESKTOP notify.next.
  assert.match(preload, /'username\.resetLink',\n {2}'chats\.blockStatus', 'chats\.block', 'chats\.unblock', 'about\.status', 'about\.openLink', 'backups\.status',\n {2}'appearance\.status', 'appearance\.set', 'voice\.play', 'voice\.pause', 'voice\.setSpeed', 'voice\.stop', 'voice\.status',\n {2}'voice\.recordStatus', 'voice\.recordList', 'voice\.recordDevice', 'voice\.recordChoose',\n {2}'voice\.recordStart', 'voice\.recordStop', 'voice\.recordCancel', 'voice\.recordSend',\n {2}'stories\.status', 'stories\.list', 'stories\.setEnabled', 'stories\.post', 'stories\.postMedia', 'stories\.ownMedia',\n {2}'stories\.customLists', 'stories\.customList', 'stories\.listCandidates', 'stories\.listCandidate', 'stories\.createList', 'stories\.groupAudiences', 'stories\.groupAudience',\n {2}'privacy\.status', 'privacy\.set', 'notify\.next', 'profiles\.view',\n {2}'profiles\.editView', 'profiles\.editSave', 'profiles\.pickPicture',\n {2}'groups\.create', 'groups\.info', 'groups\.pickPicture', 'groups\.edit',\n {2}'groups\.members', 'groups\.setRole', 'groups\.remove', 'groups\.setPermission', 'groups\.leave', 'groups\.disband',\n {2}'groups\.addCandidates', 'groups\.addMembers',\n {2}'call\.status', 'call\.place', 'call\.accept', 'call\.end', 'call\.mute', 'call\.peer',\n {2}'calls\.devices', 'calls\.device', 'calls\.allow', 'calls\.choose'\]\);/);
  assert.match(main, /const blockClient = usernameSend \? httpsChatBlocks\(usernameSend, deviceAuth\) : null;/, 'the device-authed sender of the server origin; none when unconfigured');
  assert.match(main, /const chatBlock = createChatBlock\(\{ store: \(\) => openStore, linked: \(\) => link\.context\(\)\.state === 'ready-for-initial-sync', members: \(\) => chats\.members\(\),\n {2}pending: \(\) => chats\.pending\(\), client: \(\) => blockClient, emit: \(event\) => accountSync\.emit\(event\), now: Date\.now \}\);/);
  assert.match(main, /\.\.\.chatBlockBoundary\(\(\) => chatBlock\),\n/);
});

test('the production client maps the transcribed MSGR-2.5 answers exactly, sends no body and never a malformed aci; no auth or a throw is offline', async () => {
  const sent = [];
  const answer = (status) => async (method, path, auth, body) => { sent.push([method, path, auth.username, body]); return { status, body: new Uint8Array() }; };
  const auth = () => ({ username: 'me.2', password: 'p' });
  assert.equal(portsModule.blocksPath, '/v1/accounts/blocks');
  assert.equal(await portsModule.httpsChatBlocks(answer(204), auth).block(PEER), 'done');
  assert.equal(await portsModule.httpsChatBlocks(answer(204), auth).unblock(PEER), 'done');
  assert.equal(await portsModule.httpsChatBlocks(answer(409), auth).block(PEER), 'limit', '409 BLOCK_LIMIT_REACHED');
  assert.equal(await portsModule.httpsChatBlocks(answer(409), auth).unblock(PEER), 'offline', 'DELETE has no 409');
  for (const status of [200, 400, 401, 426, 429, 500]) assert.equal(await portsModule.httpsChatBlocks(answer(status), auth).block(PEER), 'offline', String(status));
  assert.deepEqual(sent.slice(0, 2), [['PUT', `/v1/accounts/blocks/${PEER}`, 'me.2', undefined], ['DELETE', `/v1/accounts/blocks/${PEER}`, 'me.2', undefined]]);
  const count = sent.length;
  assert.equal(await portsModule.httpsChatBlocks(answer(204), () => null).block(PEER), 'offline', 'no credentials');
  assert.equal(await portsModule.httpsChatBlocks(answer(204), auth).block('6F1C2B9E-8D3A-4C57-9E21-0A4B5C6D7E8F'), 'offline', 'not a lowercase aci');
  assert.equal(await portsModule.httpsChatBlocks(answer(204), auth).block('../keys'), 'offline');
  assert.equal(sent.length, count, 'none of those reached the network');
  assert.equal(await portsModule.httpsChatBlocks(async () => { throw new Error('unreachable'); }, auth).block(PEER), 'offline');
});

test('the service holds no sender: its outward ports are the block-list client and ONE emit of a blockSync; nothing logs', async () => {
  const service = await read('src/main/chat-block.ts'), ports = await read('src/main/chat-block-ports.ts'), boundary = await read('src/main/chat-block-boundary.ts');
  for (const source of [service, ports, boundary]) assert.doesNotMatch(source, /enqueue|sendNow|console\.|kind: 'acceptSync'|kind: 'deleteSync'/);
  assert.equal([...service.matchAll(/ports\.emit\(/g)].length, 1, 'one emit call site');
  assert.match(service, /ports\.emit\(\{ v: 1, kind: 'blockSync', timestamp: Math\.max\(ports\.now\(\), stored \+ 1\), peerAci: aci, blocked \}\)/);
  assert.match(service, /if \(answer !== 'done'\) return outcome\(false, answer\);\n {4}const stored/, 'the server answer gates the emit');
});

test('the renderer reaches the channels only through block.js (and folders.js\'s read-only label), after its own confirm', async () => {
  const block = await read('src/renderer/block.js'), folders = await read('src/renderer/folders.js');
  assert.equal([...block.matchAll(/'chats\.unblock' : 'chats\.block'/g)].length, 1, 'one send site');
  assert.match(block, /if \(event\.isTrusted !== true \|\| asking\.ref === null\) return;/, 'only a trusted confirm click sends');
  assert.doesNotMatch(folders, /chats\.(un)?block'/, 'folders.js never sends a block');
  for (const file of ['chats.js', 'compose.js', 'search.js', 'multichat.js', 'requests.js', 'safety.js']) assert.doesNotMatch(await read(`src/renderer/${file}`), /invoke\('chats\.(un)?block/, file);
  assert.doesNotMatch(block, /console\.|localStorage|sessionStorage|indexedDB|fetch\(|XMLHttpRequest|WebSocket|innerHTML|require\(/);
});

test('whole-call refusals: missing, extra, mistyped or array fields and a foreign sender never reach the service or the server', async () => {
  const f = await blockFixture();
  try {
    const puts = f.h.puts.length, net = f.h.requests.length;
    const bad = [{}, { ref: 1 }, { ref: [refs.alice] }, { ref: refs.alice, aci: 'x' }, { ref: refs.alice, blocked: true }, { ref: null }];
    for (const channel of channels) {
      for (const payload of bad) await assert.rejects(f.call(channel, payload), refused, `${channel} ${JSON.stringify(payload)}`);
      for (const senderUrl of ['https://example.com/', 'file:///etc/passwd']) await assert.rejects(f.call(channel, { ref: refs.alice }, senderUrl), refused, senderUrl);
    }
    await f.settled('refused');
    assert.deepEqual([f.h.puts.length - puts, f.h.requests.length - net, f.server.calls.length], [0, 0, 0], 'nothing written, nothing requested');
  } finally { await f.cleanup(); }
});
