// MSGR-15.8-DESKTOP: the registry, preload and composition pins of chats.report, its whole-call refusals through the production
// dispatcher (forged IPC never reaches the service), and the source pins that keep Report's only outward port the account
// sync's emit (no sender, no upload route, no deleteSync, no accept).
// MSGR-16.5-DESKTOP appended appearance.* last; the registry tail offsets below include both new channels.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as boundaryModule from '../dist/main/chat-report-boundary.js';
import * as serviceModule from '../dist/main/chat-report.js';
import { capabilities } from '../dist/main/security.js';
import { refs, reportFixture } from './fixtures/report/state.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const refused = /capability refused/;

test('the registry gains exactly chats.report (followed only by MSGR-14.7-DESKTOP messages.delete, then MSGR-16.4-DESKTOP username.*): a row ref in, a done flag out, no id, aci or key field', () => {
  // MSGR-15.7-DESKTOP's three block channels and MSGR-16.12-DESKTOP's about pair came after, then MSGR-16.9-DESKTOP backups.status, MSGR-16.5-DESKTOP appearance.*, MSGR-14.24-DESKTOP voice.*, MSGR-23.4-DESKTOP stories.* and MSGR-16.1-DESKTOP privacy.*.
  assert.deepEqual(Object.keys(capabilities).slice(-70, -69), ['chats.report']);
  assert.deepEqual(capabilities['chats.report'], { request: { ref: 'string' }, response: { schemaVersion: 'number', done: 'boolean' } });
  assert.deepEqual(Object.keys(boundaryModule), ['chatReportBoundary']);
  assert.deepEqual(Object.keys(serviceModule).sort(), ['createChatReport', 'maxReports', 'readReports', 'reportsFormat', 'reportsNamespace', 'reportsRecordId']);
  assert.deepEqual(Object.keys(capabilities).filter((c) => /block/i.test(c)), ['chats.blockStatus', 'chats.block', 'chats.unblock'],
    'Block / Unblock are MSGR-15.7-DESKTOP\'s own channels (chat-block-boundary.ts), never chats.report\'s');
});

test('the preload bridges the channel; main.ts composes the service over the production ports and the boundary into the one table', async () => {
  const preload = await read('src/preload/preload.cjs'), main = await read('src/main/main.ts');
  assert.match(preload, /'settings\.setDefaultTimer', 'chats\.report', 'messages\.delete',\n {2}'username\.status', 'username\.check', 'username\.change', 'username\.copyLink', 'username\.resetLink',\n {2}'chats\.blockStatus', 'chats\.block', 'chats\.unblock', 'about\.status', 'about\.openLink', 'backups\.status',\n {2}'appearance\.status', 'appearance\.set', 'voice\.play', 'voice\.pause', 'voice\.setSpeed', 'voice\.stop', 'voice\.status',\n {2}'voice\.recordStatus', 'voice\.recordList', 'voice\.recordDevice', 'voice\.recordChoose',\n {2}'voice\.recordStart', 'voice\.recordStop', 'voice\.recordCancel', 'voice\.recordSend',\n {2}'stories\.status', 'stories\.list', 'stories\.setEnabled', 'stories\.post', 'stories\.postMedia', 'stories\.ownMedia',\n {2}'stories\.customLists', 'stories\.customList', 'stories\.listCandidates', 'stories\.listCandidate', 'stories\.createList', 'stories\.groupAudiences', 'stories\.groupAudience',\n {2}'privacy\.status', 'privacy\.set', 'notify\.next', 'profiles\.view',\n {2}'profiles\.editView', 'profiles\.editSave', 'profiles\.pickPicture',\n {2}'groups\.create', 'groups\.info', 'groups\.pickPicture', 'groups\.edit',\n {2}'groups\.members', 'groups\.setRole', 'groups\.remove', 'groups\.setPermission', 'groups\.leave', 'groups\.disband',\n {2}'groups\.addCandidates', 'groups\.addMembers',\n {2}'call\.status', 'call\.place', 'call\.accept', 'call\.end', 'call\.mute', 'call\.peer',\n {2}'calls\.devices', 'calls\.device', 'calls\.allow', 'calls\.choose'\]\);/);
  assert.match(main, /const chatReport = createChatReport\(\{ store: \(\) => openStore, linked: \(\) => link\.context\(\)\.state === 'ready-for-initial-sync', pending: \(\) => chats\.pending\(\),/);
  assert.match(main, /emit: \(event\) => accountSync\.emit\(event\), now: Date\.now \}\);\n\/\/ Typing indicators/);
  assert.match(main, /\.\.\.chatReportBoundary\(\(\) => chatReport\),\n/); // MSGR-14.7-DESKTOP's messages.delete is served after it
});

test('Report holds no sender: its only outward port is emit, it names no upload route, no deleteSync and never an acceptSync', async () => {
  const source = await read('src/main/chat-report.ts');
  assert.doesNotMatch(source, /enqueue|sendNow|httpsAuthed|upload-url|signedTransfer|kind: 'deleteSync'|kind: 'acceptSync'|acceptKey|console\./);
  assert.match(source, /ports\.emit\(\{ v: 1, kind: 'blockSync', timestamp: Math\.max\(now, stored \+ 1\), peerAci: aci, blocked: true \}\)/);
  assert.equal([...source.matchAll(/ports\.emit\(/g)].length, 1, 'one emit call site');
});

test('the renderer reaches Report only through requests.js, after its own confirm', async () => {
  const source = await read('src/renderer/requests.js');
  assert.equal([...source.matchAll(/invoke\('chats\.report'/g)].length, 1);
  for (const file of ['chats.js', 'folders.js', 'compose.js', 'search.js', 'multichat.js']) assert.doesNotMatch(await read(`src/renderer/${file}`), /chats\.report/, file);
});

test('whole-call refusals: missing, extra, mistyped or array fields and a foreign sender never reach the service', async () => {
  const f = await reportFixture();
  try {
    const puts = f.h.puts.length, net = f.h.requests.length;
    const bad = [{}, { ref: 1 }, { ref: [refs.dora] }, { ref: refs.dora, aci: 'x' }, { ref: refs.dora, everywhere: true }, { ref: null }];
    for (const payload of bad) await assert.rejects(f.call('chats.report', payload), refused, JSON.stringify(payload));
    for (const senderUrl of ['https://example.com/', 'file:///etc/passwd']) await assert.rejects(f.call('chats.report', { ref: refs.dora }, senderUrl), refused, senderUrl);
    await f.settled('refused');
    assert.deepEqual([f.h.puts.length - puts, f.h.requests.length - net], [0, 0], 'nothing written, nothing sent');
    assert.equal(f.reports(), undefined, 'no report record');
    assert.ok((await f.list()).some((r) => r.ref === refs.dora), 'still a request');
  } finally { await f.cleanup(); }
});
