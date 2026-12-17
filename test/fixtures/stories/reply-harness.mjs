// TEST BUILD ONLY (MSGR-23.7-DESKTOP): replying to / reacting to a story through the PRODUCTION path, composed as main.ts composes it:
// the dispatcher over stories-viewer-boundary.ts 'stories.reply' / 'stories.react' -> stories-viewer.ts -> story-reply.ts ->
// messages.ts pinLane().queue (sealed by the real libsignal peer sessions, the persisted outbox, delivery's PUT /v1/messages/<aci>) -> the relay.
// Built on fixtures/messages/harness.mjs (real encrypted store, the production initial-sync and message path; FAKES only at the network edge and the
// clock). A story is seeded as the sealed msgr-story/1 record stories.ts writes (the receive side of stories is test/stories.test.mjs's). Read through
// the module namespaces, so this fixture loads on a pre-fix base (no story-reply module, no reply channels) for the retained red run.
import { dispatchCapability } from '../../../dist/main/security.js';
import { decodeFile } from '../../../dist/main/attachments-codec.js';
import { createStoryViewer } from '../../../dist/main/stories-viewer.js';
import { storyViewerBoundary } from '../../../dist/main/stories-viewer-boundary.js';
import { chunkSnapshot, vector } from '../sync/phone.mjs';
import { alice, entrypoint, groupId, messagesFixture } from '../messages/harness.mjs';
import { peerDevice } from '../messages/peers.mjs';
import { sealedPhoto, stored } from './viewer.mjs';
import { fakeVideoHost } from './video-host.mjs';

const replyModule = await import('../../../dist/main/story-reply.js').catch(() => ({}));
export { alice, sealedPhoto, stored };
export const mara = '00000000-0000-4000-8000-000000000011', storyAt = 1767303000000, replyAt = 1767312000000, reactAt = 1767312001000, hour = 3_600_000;
export const tomatoes = 'First tomatoes of the year. Bring a bag Saturday.';
const direct = (id, aci, title) => ({ id, kind: 'direct', recipientAci: aci, title, timerSeconds: 0, pinned: false, blocked: false, requestState: 'accepted' });

/** The viewer + reply service over a message fixture `f`, as main.ts composes them, with the recorded fakes. */
function compose(f) {
  const emitted = [], downloads = [], fakes = { sealed: null };
  const replies = replyModule.createStoryReplies?.({ lane: () => f.messages.pinLane(), chats: () => f.h.chats, history: () => f.h.search,
    emit: async (event) => { const result = await f.h.account.emit(event); emitted.push({ event, result }); return result; }, ownRequired: () => false }) ?? null;
  // MSGR-23.25-DESKTOP made the playback host a REQUIRED port (main.ts composes electronStoryVideo()); a fake host channel stands in for it.
  const viewer = createStoryViewer({ stories: () => f.stories, now: () => f.h.clock.now, members: () => f.h.chats.members(), video: fakeVideoHost().video,
    media: { view: async () => ({ ok: false, view: null }) }, allowed: () => true, open: async () => {}, monotonic: () => 0, replies: () => replies,
    download: async (id) => { downloads.push(id); if (!fakes.sealed) throw new Error('controlled transport failure'); return Buffer.from(fakes.sealed); } });
  const handlers = Object.freeze({ ...f.handlers, ...storyViewerBoundary(() => viewer) });
  const call = (channel, payload = {}) => dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel, payload });
  /** Receives a story through stories.ts accept() (its acceptance rule and sealed record), as messages.ts hands it over. */
  const seed = async ({ authorAci, timestamp, groupId = null, body = 'quartz-story-canary', attachment = null, caption = null }) => {
    const peer = { kind: 'story', timestamp, text: attachment ? null : { body, background: '#3E6B14', font: 'display' }, attachment: attachment ? decodeFile(attachment) : null, caption, link: null, groupId };
    const refusal = await f.stories.accept(authorAci, peer, groupId);
    if (refusal !== null) throw new Error(`fixture: the story was refused: ${refusal}`);
  };
  const rowRef = (index = 0) => f.stories.list()[index].ref;
  /** stories.view of the row's `index`-th story: its storyRef and the rest of the answer. */
  const view = (index = 0, row = rowRef()) => call('stories.view', { ref: row, index });
  const puts = () => f.h.requests.filter((r) => r.method === 'PUT');
  return { f, call, seed, rowRef, view, replies, emitted, downloads, fakes, puts, viewer };
}

/** Mara (one device, an ACCEPTED direct chat) with a 1:1 conversation; the clock stands at the vector's reply time. */
export async function replyFixture() {
  const f = await messagesFixture();
  f.h.clock.now = replyAt;
  const state = JSON.parse(vector.snapshot);
  for (const g of state.groups) for (const m of g.members) if (m.aci === vector.ownAci) m.aci = f.h.ctx.aci;
  state.conversations.push(direct('conv-mara', mara, 'Mara Okafor'));
  await f.h.deliver(await f.h.frames(chunkSnapshot(Buffer.from(JSON.stringify(state), 'utf8'), { timestamp: vector.timestamp + 2 })));
  const device = peerDevice({ aci: mara });
  f.accounts.set(mara, [device]);
  return { ...compose(f), device, mara: device };
}

/**
 * A GROUP story: the synced group with Alice (2 devices, an accepted direct chat) as an active member. The reply must go to Alice alone:
 * nothing to the group, to Bob or to any other member.
 */
export async function groupReplyFixture() {
  const f = await messagesFixture({ aliceInGroup: true });
  return { ...compose(f), groupId, authorDevices: f.accounts.get(alice) };
}
