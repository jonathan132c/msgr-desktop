// TEST BUILD ONLY (MSGR-33.14-DESKTOP): the seeding and the "what does this computer still hold of the group" snapshot the disband /
// wipe suites share, over fixtures/groups/state.mjs groupsFixture({ extraMembers: 1 }). Every piece of group state is created through
// a production path (the real receive loop, send path, draft saves, account-sync reducers, stories service and history writers over
// the real encrypted store), never written as a finished state, except the two named seams below:
//   - an attachment pointer + its encrypted file: no desktop receive path stores a group's attachment today (only MSGR-12.8's history
//     import does), so they are written in history-import.ts's record shape (a msgr-attachment/1 pointer under the message ref and the
//     file through putAttachment under storedAttachmentId), next to a DIRECT chat's pair that must survive the wipe;
//   - a phone's reaction and pin on a group message arrive through the production account-sync path as sentSync documents.
// `sender` is the extra synced member: an active member of the group with NO direct chat, so anything it sends 1:1 must never create one.
import assert from 'node:assert/strict';
import { attachmentRecordId, storedAttachmentId } from '../../../dist/main/attachments.js';
import { readMessagesProgress } from '../../../dist/main/messages-progress.js';
import { historyRecordId, manifestRecordId } from '../../../dist/main/search.js';
import { readApplied } from '../../../dist/main/sync.js';
import { events } from '../account-sync/phone.mjs';
import { alice, bob, extraMemberAcis, groupId } from '../messages/harness.mjs';
import { messageFrame, textDoc } from '../messages/peers.mjs';

export { alice, bob, groupId };
export const sender = extraMemberAcis(1)[0];
/** Plaintext the scenarios store in the group: none may reach a log line. */
export const MARKER = 'quartz-lantern-group', GROUP_NAME = 'Book club', GROUP_ABOUT = 'Tuesdays';
export const GROUP_ATTACHMENT = 'attachment-group-quartz', DIRECT_ATTACHMENT = 'attachment-direct-quartz';

const live = (v) => v !== undefined && v !== null;
/** The disband document as the producer writes it (sorted keys), sealed from `device` to this computer as one 1:1 frame. */
export const disbandText = (gid = groupId, timestamp = 1_800_000_000_000) => `{"groupId":"${gid}","kind":"groupDisband","timestamp":${timestamp},"v":1}`;
export async function disbandFrame(f, device, { text = disbandText(), type, groupTag, sourceAci = device.aci, sourceDeviceId = device.deviceId, tamper = false } = {}) {
  const sealed = await device.seal(f.me(), text);
  let content = sealed.content;
  if (tamper) { const bytes = Buffer.from(content, 'base64'); bytes[bytes.length - 1] ^= 0x01; content = bytes.toString('base64'); }
  return messageFrame({ type: type ?? sealed.type, sourceAci, sourceDeviceId, timestamp: f.h.clock.now, content, ...(groupTag ? { groupId: groupTag } : {}) });
}

/** Seeds the Book club on the fixture `g` through production paths; resolves what the snapshot and the assertions need. */
export async function seedBookClub(g) {
  const f = g.f, x = f.device(sender), own = g.own, T = f.h.clock.now, store = f.h.store();
  // (1) the member's sender-key hand-off (1:1) and its group text over the production receive loop: a peer sender key + a history row.
  await f.pairWith(x);
  await f.deliver([await f.frame(x, await x.distribution(groupId))]);
  await f.deliver([messageFrame({ type: 'ciphertext', sourceAci: sender, sourceDeviceId: 1, timestamp: T, content: await x.groupSeal(groupId, textDoc(T, MARKER)), groupId })]);
  // (2) this computer's own group send: its own sender key, a group outbox entry (sent) and a history row.
  const ref = await f.ref(GROUP_NAME);
  f.h.clock.now += 1000;
  await f.call('messages.send', { ref, text: `${MARKER}-own`, quoteRef: '' });
  await f.settled('own group send');
  // (3) a draft, saved and synced as ONE draftSync (the account-state draft:group key).
  await f.call('drafts.set', { ref, text: 'quartz-lantern-draft' });
  f.fireDraftTimers(); await f.settled('draft synced');
  // (4) a member's group story over the production stories service.
  await f.deliver([await f.frame(x, { v: 1, kind: 'story', timestamp: T, text: { body: 'quartz-story-group', background: '#3E6B14', font: 'display' }, groupId }, { type: 'story' })]);
  // (5) the phone's reaction and pin on the member's message (sentSync through the production account-sync path).
  await f.h.phoneSends([{ v: 1, kind: 'sentSync', destinationAci: sender, timestamp: T + 10, content: { v: 1, kind: 'reaction', timestamp: T + 10, targetTimestamp: T, targetAuthorAci: sender, emoji: '\u{1F44D}', remove: false } },
    { v: 1, kind: 'sentSync', destinationAci: sender, timestamp: T + 11, content: { v: 1, kind: 'pin', timestamp: T + 11, targetTimestamp: T, targetAuthorAci: sender, unpin: false } }]);
  await f.settled('phone reaction and pin');
  // (6) an attachment message in the group and one in the direct chat with Alice (the control), pointer + encrypted file each.
  const conversations = readApplied(store).conversations.filter((c) => c.kind === 'group' && c.groupId === groupId).map((c) => c.id);
  assert.ok(conversations.length > 0, 'fixture: the group conversation is listed');
  const direct = readApplied(store).conversations.find((c) => c.kind === 'direct' && c.recipientAci === alice).id;
  const attached = async (conversationId, author, attachmentId, at, text) => {
    const id = `${author}:${at}`;
    await f.h.search.recordMessageHistory([{ conversationId, id, at, outgoing: false, text, expiresAt: null }]);
    const message = (await import('../../../dist/main/search.js')).messageRef(conversationId, id);
    await store.put('inbox', attachmentRecordId(message), { format: 'msgr-attachment/1', outgoing: false, state: 'ready',
      files: [{ attachmentId, contentType: 'image/png', key: 'a2V5', nonce: 'bm9uY2U=', digest: 'ZGlnZXN0', size: 8, fileName: null, stored: true }] });
    await store.putAttachment(storedAttachmentId(attachmentId), Buffer.from('sealed-bytes'));
    return message;
  };
  await attached(conversations[0], sender, GROUP_ATTACHMENT, T + 20, `${MARKER} photo`);
  await attached(direct, alice, DIRECT_ATTACHMENT, T + 21, 'quartz-direct-photo');
  const transcript = f.h.search.transcript(ref, null);
  const messages = transcript.messages.map((m) => ({ id: m.id, messageRef: m.messageRef }));
  assert.ok(messages.length >= 3, `fixture: the group holds its messages (${messages.length})`);
  return { gid: groupId, ref, conversations, direct, ids: messages.map((m) => m.id), refs: messages.map((m) => m.messageRef), x, T };
}

/** What this computer still holds of the group (and of the direct-chat control), as plain comparable data. */
export async function held(g, ctx) {
  const f = g.f, store = f.h.store(), applied = readApplied(store), versions = store.get('profile', 'account-state')?.versions ?? {}, keys = Object.keys(versions);
  const manifest = store.get('inbox', manifestRecordId)?.conversations ?? [];
  const records = ctx.conversations.flatMap((id) => {
    const n = manifest.findIndex((c) => c.id === id);
    return n < 0 ? [] : Array.from({ length: 6 }, (_, s) => store.get('inbox', historyRecordId(n, s))).filter(live);
  });
  return {
    group: applied.groups.some((x) => x.groupId === ctx.gid),
    conversations: applied.conversations.filter((c) => c.kind === 'group' && c.groupId === ctx.gid).map((c) => c.id),
    manifest: manifest.filter((c) => ctx.conversations.includes(c.id)),
    historyRecords: records.length,
    hits: f.h.search.query(MARKER).map((h) => h.chatRef),
    accountKeys: keys.filter((k) => ctx.ids.some((id) => k === `reaction:${id}` || k === `pin:${id}` || k === `edit:${id}`) || k === `draft:group:${ctx.gid}`),
    drafts: f.h.mailbox.drafts().filter((d) => ctx.conversations.includes(d.conversationId)).map((d) => d.conversationId),
    senderKeys: store.ids('inbox').filter((id) => id.startsWith('peer-sender-key/') && id.endsWith(`.${ctx.gid}`) && live(store.get('inbox', id))),
    smallRecords: [`group-info/${ctx.gid}`].filter((id) => live(store.get('inbox', id))),
    activity: ctx.conversations.filter((id) => f.h.chats.activity(id) !== null),
    stories: (f.stories.stored() ?? []).filter((s) => s.groupId === ctx.gid).length,
    pointers: ctx.refs.filter((r) => live(store.get('inbox', attachmentRecordId(r)))).length,
    groupFile: (await store.getAttachment(storedAttachmentId(GROUP_ATTACHMENT))) !== undefined,
    outbound: readMessagesProgress(store).outbound.filter((o) => o.groupId === ctx.gid).length,
    outboxGroup: f.h.mailbox.outbox().filter((e) => e.group === true && e.destinationAci === ctx.gid && e.state !== 'sent').length,
    wipeJournal: (store.get('inbox', 'group-wipe')?.pending ?? []).length,
    disbandJournal: store.get('inbox', 'group-disband')?.pending ?? [],
  };
}
/** The direct-chat control a wipe must leave alone: its encrypted file and its transcript's ids. */
export async function controls(g) {
  const f = g.f, store = f.h.store();
  return { directFile: (await store.getAttachment(storedAttachmentId(DIRECT_ATTACHMENT))) !== undefined,
    directHistory: f.h.search.transcript(await f.ref('Alice Liddell'), null).messages.map((m) => m.id) };
}

/** The assertions of a finished wipe, one per thing the ticket names, over a fresh snapshot. */
export async function assertWiped(g, ctx) {
  const after = await held(g, ctx), f = g.f;
  assert.equal(after.group, false, 'the group (and with it its key) is gone from the linked state');
  assert.deepEqual(after.conversations, [], 'the conversation is gone');
  assert.deepEqual(after.manifest.map((c) => c.segments), ctx.conversations.map(() => 0), 'the history slot holds 0 segments');
  assert.equal(after.historyRecords, 0, 'no history record is left');
  assert.deepEqual(after.hits, [], 'no message is searchable');
  assert.deepEqual(after.accountKeys, [], 'no reaction, pin, edit or draft key');
  assert.deepEqual(after.drafts, [], 'no saved draft');
  assert.deepEqual(after.senderKeys, [], 'no sender key, this device\'s own or a member\'s');
  assert.deepEqual(after.smallRecords, []);
  assert.deepEqual(after.activity, [], 'no chat activity');
  assert.equal(after.stories, 0, 'no story');
  assert.equal(after.pointers, 0, 'no attachment pointer');
  assert.equal(after.groupFile, false, 'the encrypted attachment file is deleted');
  assert.equal(after.outbound + after.outboxGroup, 0, 'no unsent group send');
  assert.equal(after.wipeJournal, 0, 'the wipe journal is empty');
  assert.deepEqual(after.disbandJournal, [], 'the disband journal is empty');
  assert.equal((await f.call('chats.status')).rows > 0, true, 'the other chats are still listed');
  assert.equal(readApplied(f.h.store()).conversations.some((c) => c.kind === 'group' && c.groupId === ctx.gid), false);
  assert.equal(f.h.chats.members().some((m) => m.groupId === ctx.gid || m.row.kind === 'group' && m.groupId === ctx.gid), false, 'the chat list no longer has the group');
  return after;
}

/**
 * MSGR-33.5-DESKTOP: `device` (another account's, or one of this account's other devices) holds a session to this computer AND has
 * answered it once, so what this computer seals to it next is libsignal's ordinary SignalMessage (envelope type `ciphertext`), never a
 * PreKeySignalMessage (`prekey`: the form of the first message on a session its peer has not answered yet). A peer answers with a 1:1
 * senderKeyDistribution for the group (the receive path stores it only for an active member, so nothing else is written); an own device
 * first reads what this computer sent it, then answers with one account-state document over the production sync path.
 */
export async function twoWay(f, device) {
  if (device.aci === f.h.ctx.aci) {
    await f.h.reads(device);
    await f.h.phoneSends([events.folderSync(f.h.clock.now + 1, [])], { sender: device });
  } else {
    if (!device.hasSession(f.me())) await pairWithoutOneTime(f, device);
    await f.deliver([await f.frame(device, await device.distribution(groupId))]);
  }
}
const uploads = new WeakMap();
/**
 * `device` installs a session to this computer from its published prekeys WITHOUT a one-time EC prekey (the signed prekey and the Kyber
 * last-resort key only): a one-time prekey is consumed by the first PreKeySignalMessage that names it, so several devices pairing from the
 * same upload (fixtures' pairWith always names the first) would leave every later one undecryptable, which a real relay (one key per
 * fetch) never does.
 */
async function pairWithoutOneTime(f, device) {
  const upload = uploads.get(f) ?? await f.h.publishPrekeys();
  uploads.set(f, upload);
  await device.installFromUpload(f.me(), { ...upload, oneTimePreKeys: [] }, f.h.ctx.registrationId);
}

/**
 * MSGR-33.5-DESKTOP: everything a groupDisband must never touch, as plain comparable data: every non-group chat row's title, activity and
 * transcript (so no 1:1 conversation was created or changed), the message requests, the chat-started record, the OS notifications and the
 * pending in-window notification.
 */
export async function noDirectSideEffects(g) {
  const f = g.f, status = await f.call('chats.status'), direct = [];
  for (const m of f.h.chats.members()) {
    if (m.row.kind === 'group') continue;
    direct.push({ title: m.row.title, kind: m.row.kind, activity: f.h.chats.activity(m.id), ids: f.h.search.transcript(m.row.ref, null)?.messages.map((x) => x.id) ?? [] });
  }
  return { direct, requests: status.requests, started: JSON.stringify(f.h.store().get('session', 'chat-started') ?? null),
    notifications: f.osNotifications.length, pending: (await f.call('notify.next')).found };
}

/** console.* and process stdout / stderr, recorded (and still forwarded); restore() resolves every chunk written meanwhile. */
export function captureLogs() {
  const chunks = [], undo = [];
  for (const m of ['log', 'info', 'warn', 'error', 'debug', 'trace']) { const original = console[m]; console[m] = (...args) => { chunks.push(args.map(String).join(' ')); }; undo.push(() => { console[m] = original; }); }
  for (const s of [process.stdout, process.stderr]) { const original = s.write; s.write = function write(chunk, ...rest) { chunks.push(String(chunk)); return original.call(this, chunk, ...rest); }; undo.push(() => { s.write = original; }); }
  return { restore() { for (const u of undo.splice(0)) u(); return chunks; } };
}
