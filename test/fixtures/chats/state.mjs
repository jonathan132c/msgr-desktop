// TEST BUILD ONLY (MSGR-13.2-DESKTOP): the chat list's controlled state, written ONLY through production writers. The
// conversations are a closed msgr-linked-initial-state-v1 snapshot the phone (real libsignal, fixtures/sync/phone.mjs)
// sends over the production initial-sync path (fixtures/sync/harness.mjs: real encrypted store, outbox, delivery session,
// coordinator) and sync.ts applies; drafts go through outbox.ts saveDraft (msgr-drafts/1); activity through the production
// chats.ts recordConversationActivity(). The chats module and boundary are the production ones, composed as main.ts does.
// FAKES: only the harness's network edge (it records every request, so a test can prove none was made) and the clock.
import { chatsBoundary } from '../../../dist/main/chats-boundary.js';
import { createChats } from '../../../dist/main/chats.js';
import { createProfiles } from '../../../dist/main/profiles.js';
import { profileCodec } from '../../../dist/main/profile-codec.js';
import { profileRoutes } from '../../../dist/main/profile-ports.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import { syncHarness } from '../sync/harness.mjs';
import { chunkSnapshot, vector } from '../sync/phone.mjs';

/** A lowercase-uuid aci made of one hex digit. */
export const aci = (d) => `${d.repeat(8)}-${d.repeat(4)}-4${d.repeat(3)}-8${d.repeat(3)}-${d.repeat(12)}`;
export const acis = Object.freeze({ mara: aci('a'), priya: aci('b'), jonas: aci('c'), dad: aci('d'), stranger: aci('e'), lena: aci('f'), quiet: aci('9') });
/** Discovery hashes (strict base64): they must never cross IPC. */
export const hashes = Object.freeze(['aGFzaC1h', 'aGFzaC1i', 'aGFzaC1j', 'aGFzaC1k', 'aGFzaC1m']);
const direct = (id, recipientAci, extra = {}) => ({ id, kind: 'direct', recipientAci, timerSeconds: 0, pinned: false, blocked: false, requestState: 'accepted', ...extra });
/** Pinned (Mara, Note to Self), plain (Priya, Jonas), untitled and never active (quiet), a message request (Stranger). */
export const snapshot = Object.freeze({ v: 1,
  contacts: [{ aci: acis.mara, numberHashes: [hashes[0]], username: 'mara.01' }, { aci: acis.priya, numberHashes: [hashes[1]], username: 'priya.02' },
    { aci: acis.jonas, numberHashes: [hashes[2]], username: 'jonas.03' }, { aci: acis.dad, numberHashes: [hashes[3]], username: 'dad.04' },
    { aci: acis.stranger, numberHashes: [hashes[4]] }, { aci: acis.lena, numberHashes: [], username: 'lena.06' }],
  groups: [],
  conversations: [direct('conv-mara', acis.mara, { title: 'Mara Okafor', pinned: true }),
    { id: 'conv-self', kind: 'noteToSelf', title: 'Note to Self', timerSeconds: 0, pinned: true, blocked: false, requestState: 'accepted' },
    direct('conv-priya', acis.priya, { title: 'Priya Lal' }), direct('conv-jonas', acis.jonas, { title: 'Jonas Reyes' }),
    direct('conv-quiet', acis.quiet), direct('conv-request', acis.stranger, { title: 'Stranger', requestState: 'pending' })],
  settings: { readReceipts: true, typingIndicators: true, linkPreviews: false, defaultTimerSeconds: 0, numberVisibility: 'nobody', findByNumber: 'nobody' } });

/** The controlled clock: 2027-01-15 08:15 UTC (tests set TZ=UTC). */
export const T = 1800000900000;
export const hour = 3_600_000, day = 24 * hour;
export const entry = 'file:///app/dist/renderer/index.html';

/** Applies the snapshot through the production sync path and composes the production chats module + boundary over it. */
export async function chatsFixture({ applied: withSnapshot = true } = {}) {
  const h = await syncHarness();
  try {
    await h.sync.start(); await h.settled('snapshot request sent'); await h.phoneReads();
    if (withSnapshot) {
      await h.deliver(await h.frames(chunkSnapshot(Buffer.from(JSON.stringify(snapshot), 'utf8'))));
      if (h.sync.status().state !== 'applied') throw new Error('fixture snapshot did not apply');
    }
  } catch (error) { await h.cleanup(); throw error; }
  // These established fixture names now come from resolved private profiles, ahead of their usernames. Seed through the
  // production resolver/codec/store, with only the relay edge controlled. No profile is invented by createChats.
  const key = Buffer.alloc(32, 0x42), records = new Map(snapshot.conversations.filter((c) => c.kind === 'direct' && c.title && c.requestState === 'accepted')
    .map((c) => [c.recipientAci, { nameCiphertext: profileCodec.sealName(key, c.title), aboutCiphertext: profileCodec.sealAbout(key, ''),
      identityKey: Buffer.concat([Buffer.of(5), Buffer.alloc(32)]).toString('base64'), updatedAt: 'controlled-profile' }]));
  const profiles = createProfiles({ store: h.store, context: h.context,
    routes: profileRoutes(async (_method, path) => ({ status: 200, body: Buffer.from(JSON.stringify(records.get(path.slice('/v1/profile/'.length)))) })),
    objects: { get: async () => { throw new Error('fixture has no avatar'); } }, media: { prepare: async () => { throw new Error('fixture has no avatar'); } } });
  if (withSnapshot) for (const aci of records.keys()) await profiles.learn(aci, key.toString('base64'));
  profiles.stop(); await profiles.settled(); key.fill(0);
  const clock = { now: T }, link = { linked: true };
  const chats = createChats({ store: () => h.store(), linked: () => link.linked, drafts: () => h.mailbox.drafts(), now: () => clock.now });
  const handlers = chatsBoundary(() => chats, () => clock.now);
  const call = (channel, payload = {}, senderUrl = entry) => dispatchCapability(handlers, { senderUrl, entrypoint: entry, channel, payload });
  /** The named row-state fixtures: unread + mention (Jonas), a draft (Priya), unread on a pinned chat (Mara); Note to Self has none. */
  const seed = async () => {
    await chats.recordConversationActivity('conv-mara', { at: T - 3 * day, unreadCount: 1, mentioned: false });
    await chats.recordConversationActivity('conv-priya', { at: T - 2 * hour, unreadCount: 0, mentioned: false });
    await chats.recordConversationActivity('conv-jonas', { at: T - hour, unreadCount: 3, mentioned: true });
    await h.mailbox.saveDraft('conv-priya', 'I can cover Thursday if\nyou still need someone', T - 90 * 60_000);
  };
  /** A NEWER phone snapshot over the same production path (sync.ts merges it by conversation id). */
  let newest = vector.timestamp;
  const apply = async (doc) => {
    newest += 1000;
    await h.deliver(await h.frames(chunkSnapshot(Buffer.from(JSON.stringify(doc), 'utf8'), { timestamp: newest })));
    const ids = h.store().get('profile', 'linked-state').conversations.map((c) => c.id);
    if (!doc.conversations.every((c) => ids.includes(c.id))) throw new Error('newer fixture snapshot did not apply');
  };
  return { h, chats, clock, link, handlers, call, seed, apply, cleanup: () => h.cleanup() };
}
