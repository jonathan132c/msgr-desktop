// MSGR-14.15-DESKTOP AC1 through the production dispatcher (security.ts dispatchCapability) over links-boundary.ts, links.ts,
// search.ts and chats.ts, on history written only by the production writer recordMessageHistory() (fixtures/search/state.mjs:
// a real linked encrypted store). The ONLY fake is the injected opener port main.ts binds to shell.openExternal: a spy that
// records what would reach the OS default browser. Every refusal asserts BOTH 'capability refused' AND an uncalled opener,
// so a refusal that still opened something (or an open that never happened) cannot pass. The request has no URL field: a
// forged request can name only a link inside a listed chat's stored message, which the main process re-derives itself.
process.env.TZ = 'UTC';
// MSGR-16.5-DESKTOP appended appearance.* last; the registry tail offsets below include both new channels.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chatRef } from '../dist/main/chats.js';
import { linksBoundary, minOpenIntervalMs } from '../dist/main/links-boundary.js';
import { messageRef } from '../dist/main/search.js';
import { capabilities, dispatchCapability } from '../dist/main/security.js';
import { allowed, hostile } from './fixtures/links/corpus.mjs';
import { T, entry, searchFixture } from './fixtures/search/state.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

/** The search fixture plus messages.openUrl over a spy opener and a controlled monotonic clock. */
async function linksFixture(messages = [], { fail = false } = {}) {
  const f = await searchFixture();
  const opened = [], mono = { now: 10_000 };
  const open = async (url) => { opened.push(url); if (fail) throw new Error('no default browser'); };
  f.handlers = { ...f.handlers, ...linksBoundary(() => f.search, () => f.chats, open, () => mono.now) };
  await f.seed();
  await f.search.recordMessageHistory(messages.map((m, i) => ({ conversationId: 'conv-mara', id: `l${i}`, at: f.clock.now - 60_000 + i, outgoing: i % 2 === 1,
    expiresAt: null, ...m })));
  const ref = (i, conversationId = 'conv-mara') => ({ chatRef: chatRef(conversationId), messageRef: messageRef(conversationId, `l${i}`) });
  const openUrl = (payload, senderUrl = entry) => dispatchCapability(f.handlers, { senderUrl, entrypoint: entry, channel: 'messages.openUrl', payload });
  /** Lets the throttle window pass (the controlled clock; nothing waits). */
  const later = () => { mono.now += minOpenIntervalMs; };
  return Object.assign(f, { opened, mono, ref, openUrl, later });
}

test('the registry gains exactly messages.openUrl: opaque refs + an index in, an opened flag out, NO url field', async () => {
  // Followed only by MSGR-14.2-DESKTOP's messages.read (test/receipts-capability.test.mjs) and the MSGR-14.3-DESKTOP typing
  // pair (test/typing-capability.test.mjs), then MSGR-14.6-DESKTOP's messages.edit.
  assert.deepEqual(Object.keys(capabilities).slice(-92, -87), ['messages.openUrl', 'messages.read', 'typing.set', 'typing.status', 'messages.edit']);
  assert.deepEqual(capabilities['messages.openUrl'], { request: { chatRef: 'string', messageRef: 'string', index: 'number' },
    response: { schemaVersion: 'number', opened: 'boolean' } });
  for (const field of [...Object.keys(capabilities['messages.openUrl'].request), ...Object.keys(capabilities['messages.openUrl'].response)]) {
    assert.doesNotMatch(field, /url|href|link|scheme|path|command|aci|hash|key|^id$|conversation/i, field);
  }
  // MSGR-15.2-DESKTOP's three safety.* channels sit between attachments.image (+ MSGR-14.12-DESKTOP's attachments.animation) and messages.openUrl.
  assert.match(await read('src/preload/preload.cjs'), /'attachments\.retry', 'attachments\.thumbnail', 'attachments\.image',\n {2}'attachments\.animation',\n {2}'safety\.status', 'safety\.verify', 'safety\.accept', 'messages\.openUrl', 'messages\.read', 'typing\.set', 'typing\.status', 'messages\.edit',\n {2}'onboarding\.status', 'onboarding\.username', 'onboarding\.claim', 'onboarding\.complete', 'chats\.pin', 'chats\.delete', 'chats\.disbandAllowed', 'chats\.disband',\n {2}'preview\.generate', 'preview\.cancel', 'preview\.card',\n {2}'messages\.react', 'messages\.pin', 'messages\.pins', 'chats\.timer', 'chats\.setTimer', 'settings\.setDefaultTimer', 'chats\.report', 'messages\.delete',\n {2}'username\.status', 'username\.check', 'username\.change', 'username\.copyLink', 'username\.resetLink',\n {2}'chats\.blockStatus', 'chats\.block', 'chats\.unblock', 'about\.status', 'about\.openLink', 'backups\.status',\n {2}'appearance\.status', 'appearance\.set', 'voice\.play', 'voice\.pause', 'voice\.setSpeed', 'voice\.stop', 'voice\.status',\n {2}'voice\.recordStatus', 'voice\.recordList', 'voice\.recordDevice', 'voice\.recordChoose',\n {2}'voice\.recordStart', 'voice\.recordStop', 'voice\.recordCancel', 'voice\.recordSend',\n {2}'stories\.status', 'stories\.list', 'stories\.setEnabled', 'stories\.post', 'stories\.postMedia', 'stories\.ownMedia',\n {2}'stories\.customLists', 'stories\.customList', 'stories\.listCandidates', 'stories\.listCandidate', 'stories\.createList', 'stories\.groupAudiences', 'stories\.groupAudience',\n {2}'privacy\.status', 'privacy\.set', 'notify\.next', 'profiles\.view',\n {2}'profiles\.editView', 'profiles\.editSave', 'profiles\.pickPicture',\n {2}'groups\.create', 'groups\.info', 'groups\.pickPicture', 'groups\.edit',\n {2}'groups\.members', 'groups\.setRole', 'groups\.remove', 'groups\.setPermission', 'groups\.leave', 'groups\.disband',\n {2}'groups\.addCandidates', 'groups\.addMembers',\n {2}'call\.status', 'call\.place', 'call\.accept', 'call\.end', 'call\.mute', 'call\.peer',\n {2}'calls\.devices', 'calls\.device', 'calls\.allow', 'calls\.choose'\]\);/);
  // main.ts binds the opener port to the OS default browser, and nothing else in the main process opens a message link.
  const main = await read('src/main/main.ts');
  assert.match(main, /\.\.\.linksBoundary\(\(\) => search, \(\) => chats, \(url\) => shell\.openExternal\(url\), \(\) => performance\.now\(\)\)/);
  // MSGR-16.12-DESKTOP adds the ONE other call site: Help and About's fixed named link (about-boundary.ts), never a message link.
  assert.equal(main.match(/shell\.openExternal/g)?.length, 2, 'two openExternal call sites: message links and the about link');
  assert.match(main, /\.\.\.aboutBoundary\(\{ version: \(\) => app\.getVersion\(\), open: \(url\) => shell\.openExternal\(url\),/);
});

test('AC1: an allowed link in a listed chat\'s stored message reaches the opener exactly once, as its parsed https URL', async () => {
  const f = await linksFixture([{ text: 'the plan is at https://example.com/plan?v=2.' }]);
  try {
    assert.deepEqual(await f.openUrl({ ...f.ref(0), index: 0 }), { schemaVersion: 1, opened: true });
    assert.deepEqual(f.opened, ['https://example.com/plan?v=2']);
  } finally { await f.cleanup(); }
});

test('AC1: every corpus link opens as the main process re-derives it (index by index), never as anything the renderer sent', async () => {
  const f = await linksFixture(allowed.map((c) => ({ text: c.text })));
  try {
    for (const [i, c] of allowed.entries()) {
      for (const [index, link] of c.links.entries()) {
        f.later();
        assert.deepEqual(await f.openUrl({ ...f.ref(i), index }), { schemaVersion: 1, opened: true }, `${c.name} #${index}`);
        assert.equal(f.opened.at(-1), new URL(link).href, `${c.name} #${index}`);
      }
      await assert.rejects(f.openUrl({ ...f.ref(i), index: c.links.length }), /capability refused/, `${c.name}: past its last link`);
    }
    assert.equal(f.opened.length, allowed.reduce((n, c) => n + c.links.length, 0));
  } finally { await f.cleanup(); }
});

test('AC1: a hostile or malformed URL stored in a message is refused for every index and never reaches the opener', async () => {
  const f = await linksFixture(hostile.map((c) => ({ text: c.text })));
  try {
    for (const [i, c] of hostile.entries()) {
      for (const index of [0, 1, 2]) {
        f.later();
        await assert.rejects(f.openUrl({ ...f.ref(i), index }), /capability refused/, `${c.name} #${index}`);
      }
    }
    assert.deepEqual(f.opened, [], 'no hostile URL reached the OS');
  } finally { await f.cleanup(); }
});

test('AC1: forged renderer IPC fails closed and opens nothing: foreign senders, malformed payloads, an injected URL, unknown refs', async () => {
  const f = await linksFixture([{ text: 'https://example.com/ok' }]);
  try {
    const good = { ...f.ref(0), index: 0 };
    const polluted = Object.assign(Object.create({ index: 0 }), { chatRef: good.chatRef, messageRef: good.messageRef });
    const accessor = Object.defineProperty({ chatRef: good.chatRef, messageRef: good.messageRef }, 'index', { enumerable: true, get: () => 0 });
    const malformed = [{}, null, [], 'https://example.com/ok', { url: 'file:///etc/passwd' }, { ...good, url: 'javascript:alert(1)' },
      { ...good, index: '0' }, { chatRef: good.chatRef, index: 0 }, { ...good, messageRef: 1 }, polluted, accessor,
      JSON.parse(`{"chatRef":"${good.chatRef}","messageRef":"${good.messageRef}","index":0,"__proto__":{"url":"file:///etc/passwd"}}`)];
    for (const payload of malformed) await assert.rejects(f.openUrl(payload), /capability refused/, JSON.stringify(payload)?.slice(0, 80));
    for (const senderUrl of ['https://example.com/', 'file:///etc/passwd', `${entry}?x=1`, `${entry}#x`, 'devtools://devtools/bundled/inspector.html', '']) {
      await assert.rejects(f.openUrl(good, senderUrl), /capability refused/, senderUrl);
    }
    const unknown = [{ ...good, chatRef: 'a'.repeat(32) }, { ...good, messageRef: 'b'.repeat(32) }, { ...good, chatRef: 'conv-mara' },
      { ...good, messageRef: 'l0' }, { ...good, chatRef: good.chatRef.toUpperCase() }, { ...good, index: -1 }, { ...good, index: 0.5 },
      { ...good, index: Number.MAX_SAFE_INTEGER + 1 }, { ...good, index: Number.NaN }, { ...good, index: Infinity },
      // A real message of another LISTED chat named under Mara's chat ref, and the seeded unlisted message request's message.
      { chatRef: good.chatRef, messageRef: messageRef('conv-priya', 'p1'), index: 0 }, { ...f.ref(0, 'conv-request'), messageRef: messageRef('conv-request', 'r1'), index: 0 }];
    for (const payload of unknown) await assert.rejects(f.openUrl(payload), /capability refused/, JSON.stringify(payload).slice(0, 120));
    await assert.rejects(dispatchCapability(f.handlers, { senderUrl: entry, entrypoint: entry, channel: 'messages.openURL', payload: good }), /capability refused/);
    assert.deepEqual(f.opened, [], 'nothing forged reached the OS');
    // Canary: the same fixture DOES open the stored link when asked properly, so the refusals above were not a dead path.
    assert.deepEqual(await f.openUrl(good), { schemaVersion: 1, opened: true });
    assert.deepEqual(f.opened, ['https://example.com/ok']);
  } finally { await f.cleanup(); }
});

test('AC1: a link in a message request (never listed) or a deleted / expired message is refused; the opener stays uncalled', async () => {
  const f = await linksFixture([{ text: 'https://example.com/gone' }, { text: 'https://example.com/expiring', expiresAt: T }]);
  try {
    await f.search.recordMessageHistory([{ conversationId: 'conv-request', id: 'l9', at: f.clock.now - 1, outgoing: false, text: 'https://example.com/req', expiresAt: null }]);
    await assert.rejects(f.openUrl({ chatRef: chatRef('conv-request'), messageRef: messageRef('conv-request', 'l9'), index: 0 }), /capability refused/, 'request');
    await assert.rejects(f.openUrl({ ...f.ref(1), index: 0 }), /capability refused/, 'expired');
    assert.deepEqual(await f.openUrl({ ...f.ref(0), index: 0 }), { schemaVersion: 1, opened: true }, 'canary: live before the delete');
    await f.search.deleteMessage('conv-mara', 'l0');
    f.later();
    await assert.rejects(f.openUrl({ ...f.ref(0), index: 0 }), /capability refused/, 'deleted');
    assert.deepEqual(f.opened, ['https://example.com/gone']);
  } finally { await f.cleanup(); }
});

test('AC1: a renderer looping the call cannot flood the OS: one open per interval, and a failing opener answers opened: false', async () => {
  const f = await linksFixture([{ text: 'https://example.com/a https://example.com/b' }]);
  try {
    assert.equal((await f.openUrl({ ...f.ref(0), index: 0 })).opened, true);
    for (let i = 0; i < 5; i++) assert.deepEqual(await f.openUrl({ ...f.ref(0), index: 1 }), { schemaVersion: 1, opened: false }, `throttled ${i}`);
    f.mono.now += minOpenIntervalMs - 1;
    assert.equal((await f.openUrl({ ...f.ref(0), index: 1 })).opened, false, 'still inside the interval');
    f.mono.now += 1;
    assert.equal((await f.openUrl({ ...f.ref(0), index: 1 })).opened, true, 'the interval passed');
    assert.deepEqual(f.opened, ['https://example.com/a', 'https://example.com/b']);
  } finally { await f.cleanup(); }
  const g = await linksFixture([{ text: 'https://example.com/x' }], { fail: true });
  try {
    assert.deepEqual(await g.openUrl({ ...g.ref(0), index: 0 }), { schemaVersion: 1, opened: false }, 'no default browser: not opened, no detail');
    assert.deepEqual(g.opened, ['https://example.com/x']);
  } finally { await g.cleanup(); }
});
