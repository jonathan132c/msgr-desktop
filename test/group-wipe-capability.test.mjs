// MSGR-33.14-DESKTOP AC4 (the log clause) and the wiring pins: no log line carries the group name, message text or keys, proven two ways
// (a source scan of every file the ticket touched, and a runtime capture of console + stdout + stderr across the real wipe scenarios), plus
// the production composition's pins (main.ts) and the small primitives the wipe added (notifier cancel, outbox discardGroup).
// `npm run check` (typecheck + lint + build + every test file) is the ticket's own acceptance wrapper; it runs this file with the rest.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createMailbox } from '../dist/main/outbox.js';
import { createReactionNotifier } from '../dist/main/reaction-notify.js';
import { readApplied } from '../dist/main/sync.js';
import { groupsFixture } from './fixtures/groups/state.mjs';
import { GROUP_ABOUT, GROUP_NAME, MARKER, assertWiped, disbandFrame, groupId, seedBookClub, sender, captureLogs } from './fixtures/groups/disband.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('MSGR-33.14 AC4 no file the ticket touched calls console.* or the diagnostics logger', async () => {
  const files = ['src/main/group-wipe.ts', 'src/main/group-disband.ts', 'src/main/groups-ports.ts', 'src/main/groups-codec.ts', 'src/main/sync.ts', 'src/main/messages-group.ts',
    'src/main/messages-codec.ts', 'src/main/chats.ts', 'src/main/stories.ts', 'src/main/outbox.ts', 'src/main/device-store.ts', 'src/main/search.ts', 'src/main/reaction-notify.ts', 'src/renderer/ui.js'];
  for (const file of files) {
    const source = await read(file);
    assert.doesNotMatch(source, /\bconsole\s*\./, `${file}: no console call`);
    assert.doesNotMatch(source, /from '\.\/diagnostics(-store)?\.js'|\bprocess\.std(out|err)\b/, `${file}: no diagnostics logger and no stdout / stderr write`);
  }
});

test('MSGR-33.14 wiring: main.ts composes the ONE wipe over the sync lane and the disband service into every path that sees a group 404 or a groupDisband', async () => {
  const main = await read('src/main/main.ts');
  assert.match(main, /const groupWipe = createGroupWipe\(\{ store: \(\) => openStore, exclusive: \(work\) => initialSync\.exclusive\(work\), search: \(\) => search, chats: \(\) => chats,/);
  assert.match(main, /cancel: \(refs\) => notes\.cancel\(refs\)/, 'the wipe cancels the group\'s notifications (MSGR-16.6: reactions AND messages, through notification-compose.ts)');
  assert.match(main, /const groupDisband: GroupDisband = createGroupDisband\(\{ store: \(\) => openStore, context: \(\) => link\.context\(\), wipe: groupWipe,/);
  assert.equal((main.match(/httpsGroups\([a-zA-Z]+, deviceAuth, \(id\) => groupDisband\.gone\(id\), seenGroup\)/g) ?? []).length, 5, 'every production group client carries the observer (create/edit, members, the disband check, and MSGR-33.5-DESKTOP\'s disband service, whose DELETE 404 reaches the wipe)');
  assert.match(main, /groupDisband: \(\) => groupDisband,\n {4}snapshotApplied:/, 'sync.ts hands an own device\'s groupDisband over');
  assert.match(main, /previews: \(\) => linkPreviews, stories: \(\) => stories, groupDisband: \(\) => groupDisband,/, 'messages.ts routes a groupDisband through the production dispatcher');
  assert.match(main, /await groupMembers\.settled\(\); await groupJoins\.settled\(\); await groupDisband\.settled\(\);/, 'drained before the wipe closes the store (MSGR-15.5-DESKTOP\'s link joins between)');
  const messages = await read('src/main/messages.ts');
  assert.match(messages, /else if \(doc\?\.kind === 'story' \|\| doc\?\.kind === 'groupDisband' \|\| doc\?\.kind === 'groupKey' \|\| doc\?\.kind === 'screenshotPolicy' \|\| doc\?\.kind === 'screenshotLock'\) refusal = await handOffDocument\(ports, aci, doc, verdict\.group, from\);/); // MSGR-33.11-DESKTOP: the two screenshot documents, 1:1 only (handOffDocument refuses a group tag)
  assert.ok(messages.trimEnd().split('\n').length <= 700, 'messages.ts stays within the 700-line gate');
});

test('MSGR-33.14 reaction-notify cancel(): closes only the wiped chat\'s shown notifications (never another chat\'s) and drops its pending in-window items', () => {
  const own = '11111111-1111-4111-8111-111111111111', peer = (n) => `00000000-0000-4000-8000-00000000000${n}`, ref = (n) => String(n).repeat(32);
  const closed = [], shown = [];
  let focused = false;
  const members = [1, 2].map((n) => ({ id: `c${n}`, aci: peer(n), row: { ref: ref(n), kind: 'direct', title: `Name ${n}` } }));
  const notes = createReactionNotifier({ members: () => members, history: () => ({ quotable: () => ({ id: `${own}:5`, outgoing: true, system: null, messageRef: 'm' }) }),
    attachmentKind: () => null, muted: () => false, focused: () => focused,
    notify: (title) => { shown.push(title); return { close: () => { closed.push(title); if (title === 'Name 2') throw new Error('already gone'); } }; } });
  const react = (n) => notes.reacted(`c${n}`, peer(n), own, { kind: 'reaction', timestamp: 6, targetTimestamp: 5, targetAuthorAci: own, emoji: '\u{1F44D}', remove: false }, 'applied');
  react(1); react(2); react(1);
  assert.deepEqual(shown, ['Name 1', 'Name 2', 'Name 1']);
  notes.cancel([ref(1)]);
  assert.deepEqual(closed, ['Name 1', 'Name 1'], 'only chat 1\'s two handles closed; chat 2\'s (a direct-chat control) stays open');
  notes.cancel([ref(1)]);
  assert.deepEqual(closed, ['Name 1', 'Name 1'], 'idempotent: nothing closes twice');
  notes.cancel([ref(2)]);
  assert.deepEqual(closed.at(-1), 'Name 2', 'a handle that throws on close changes nothing else');
  focused = true; react(1); react(2);
  notes.cancel([ref(1)]);
  assert.equal(notes.next()?.title, 'Name 2', 'the pending in-window item of the cancelled chat is dropped, the other kept');
  assert.equal(notes.next(), null);
  // reset() (a wipe, unlink or idle expiry) closes every tracked OS notification, once, not only drops the handles.
  focused = false; closed.length = 0; react(1); react(2);
  notes.reset();
  assert.deepEqual(closed, ['Name 1', 'Name 2'], 'reset() closed every shown notification');
  notes.reset();
  assert.deepEqual(closed, ['Name 1', 'Name 2'], 'a second reset closes nothing again');
});

test('MSGR-33.14 outbox discardGroup(): drops the group\'s pending and parked sealed sends only (another group\'s and a 1:1 send stay)', async () => {
  const records = new Map(), store = { get: (ns, id) => (records.has(`${ns}/${id}`) ? structuredClone(records.get(`${ns}/${id}`)) : undefined), ids: (ns) => [...records.keys()].filter((k) => k.startsWith(`${ns}/`)).map((k) => k.slice(ns.length + 1)),
    put: async (ns, id, value) => { records.set(`${ns}/${id}`, structuredClone(value)); } };
  const mailbox = createMailbox(() => store), a = '33333333-3333-4333-8333-333333333333', b = '44444444-4444-4444-8444-444444444444', member = '55555555-5555-4555-8555-555555555555';
  const item = (aci) => ({ destinationAci: aci, destinationDeviceId: 1, destinationRegistrationId: 1, type: 'ciphertext', content: 'AAEC' });
  await mailbox.enqueue({ id: 'g-a', destinationAci: a, timestamp: 1, messages: [item(member)], group: true });
  await mailbox.enqueue({ id: 'g-b', destinationAci: b, timestamp: 2, messages: [item(member)], group: true });
  await mailbox.enqueue({ id: 'one', destinationAci: member, timestamp: 3, messages: [{ destinationDeviceId: 1, destinationRegistrationId: 1, type: 'ciphertext', content: 'AAEC' }] });
  assert.equal(await mailbox.discardGroup(a), 1);
  assert.deepEqual(mailbox.outbox().map((e) => e.id), ['g-b', 'one']);
  assert.equal(await mailbox.discardGroup(a), 0, 'idempotent');
});

/** Every distinctive value the wipe must keep out of a log: the name, the about text, the message marker, the group key (base64 and hex), each sender-key record and the group id. */
function needles(g) {
  const store = g.f.h.store(), group = readApplied(store).groups.find((x) => x.groupId === groupId);
  const keyRecords = store.ids('inbox').filter((id) => id.startsWith('peer-sender-key/') && id.endsWith(`.${groupId}`)).map((id) => store.get('inbox', id).value);
  return [GROUP_NAME, GROUP_ABOUT, MARKER, group.key, Buffer.from(group.key, 'base64').toString('hex'), ...keyRecords, groupId];
}
const leaks = (chunks, values) => values.filter((v) => chunks.some((c) => c.includes(v)));

test('MSGR-33.14 AC4 runtime: across the 404 wipe, the retry on connect and a PATCH-404 wipe, no console / stdout / stderr chunk carries the name, text, key, sender key or group id', async () => {
  // (a) a groupDisband whose check fails once (network error), is retried on the next connect and wipes.
  let g = await groupsFixture({ extraMembers: 1 });
  try {
    const ctx = await seedBookClub(g), values = needles(g), capture = captureLogs();
    let chunks;
    try {
      g.relay.mode.get = 'down';
      await g.f.deliver([await disbandFrame(g.f, g.f.device(sender))]);
      g.relay.disband(groupId); g.relay.mode.get = undefined;
      await g.f.h.reconnect(); await g.settled('retried on connect');
    } finally { chunks = capture.restore(); }
    await assertWiped(g, ctx);
    assert.deepEqual(leaks(chunks, values), [], 'nothing about the group reached a log line (disband + retry)');
  } finally { await g.cleanup(); }
  // (b) any group route's 404: a PATCH (groups.edit) the relay answers "no such group".
  g = await groupsFixture({ extraMembers: 1 });
  try {
    const ctx = await seedBookClub(g), values = needles(g), capture = captureLogs();
    let chunks;
    try {
      g.relay.disband(groupId);
      await g.call('groups.edit', { ref: ctx.ref, name: 'renamed quartz', about: 'about quartz', picture: 'keep' });
      await g.settled('wiped by the edit');
    } finally { chunks = capture.restore(); }
    await assertWiped(g, ctx);
    assert.deepEqual(leaks(chunks, values), [], 'nothing about the group reached a log line (PATCH 404)');
  } finally { await g.cleanup(); }
});
