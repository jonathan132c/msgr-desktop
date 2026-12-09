// TEST BUILD ONLY (MSGR-23.20-DESKTOP): posting a text story through the PRODUCTION path, composed as main.ts composes it:
// stories-boundary.ts 'stories.post' (through the production dispatcher) -> stories-post.ts createStoryPoster -> stories.ts
// myStoryAudience / acceptedDirect -> messages.ts storyLane() (real libsignal peer sessions) -> delivery.ts sendNow -> the relay.
// Built on fixtures/messages/harness.mjs (real encrypted store, the production initial-sync path, the real delivery session; FAKES
// only at the network edge, which answers PUT /v1/messages/<aci> as msgr-server's storeBatch does, 409 / 410 included, and the
// clock). The phone's newer snapshot adds the direct conversations each acceptance source needs:
//   Alice  (2 devices) accepted by the synced requestState (the retained vector's conversation)
//   Erin   a synced PENDING request this account accepted (the accept:<aci> account-state key)
//   Fay    a contact with no conversation, started here through New message (chats.start: a local start)
//   Gus    a synced ACCEPTED conversation blocked by this account's block:<aci> account-state key
//   Dora   a synced PENDING request (never accepted)
// (the vector's Cara is pending AND flagged blocked; Bob is a contact without a conversation.) Read through the module namespaces,
// so this fixture loads on a pre-fix base (no poster module, no storyLane) for the retained red run.
import { readAccountState } from '../../../dist/main/account-sync-reducers.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import * as boundaryModule from '../../../dist/main/stories-boundary.js';
import { chunkSnapshot, vector } from '../sync/phone.mjs';
import { alice, bob, cara, entrypoint, messagesFixture } from '../messages/harness.mjs';
import { peerDevice } from '../messages/peers.mjs';

const postModule = await import('../../../dist/main/stories-post.js').catch(() => ({}));
export { alice, bob, cara };
export const erin = '66666666-6666-4666-8666-666666666666', fay = '77777777-7777-4777-8777-777777777777';
export const gus = '88888888-8888-4888-8888-888888888888', dora = '55555555-5555-4555-8555-555555555555';
/** The AC1 story: Moss (the renderer's swatch word; the document carries its wire hex #3E6B14), display, no link. */
export const movingDay = Object.freeze({ text: 'Moving day is Sunday. Pizza for anyone with a dolly.', background: 'moss', font: 'display', link: '', audience: 'my-story' });
const direct = (id, aci, title, requestState) => ({ id, kind: 'direct', recipientAci: aci, title, timerSeconds: 0, pinned: false, blocked: false, requestState });
const json = (status, value) => ({ status, body: new Uint8Array(Buffer.from(JSON.stringify(value))) });

/**
 * The audience every story-posting fixture shares (MSGR-23.20-DESKTOP, split out for MSGR-23.21-DESKTOP's media harness, behaviour unchanged):
 * the phone's newer snapshot with Erin / Gus / Dora, the accept: and block: keys, Fay's local start and the peers' devices on the relay edge.
 * `f` is a messagesFixture() (the attachments harness's `a.f` is one).
 */
export async function seedAudience(f) {
  const state = JSON.parse(vector.snapshot);
  for (const g of state.groups) for (const m of g.members) if (m.aci === vector.ownAci) m.aci = f.h.ctx.aci;
  state.conversations.push(direct('conv-erin', erin, 'Erin Vale', 'pending'), direct('conv-gus', gus, 'Gus Moor', 'accepted'), direct('conv-dora', dora, 'Dora Quinn', 'pending'));
  state.contacts.push({ aci: fay, numberHashes: [], username: 'fay.11' });
  await f.h.deliver(await f.h.frames(chunkSnapshot(Buffer.from(JSON.stringify(state), 'utf8'), { timestamp: vector.timestamp + 2 })));
  const account = readAccountState(f.h.store()), now = f.h.clock.now;
  await f.h.store().put('profile', 'account-state', { ...account, versions: { ...account.versions, [`accept:${erin}`]: [now, '1'], [`block:${gus}`]: [now, '1'] } });
  const contact = f.h.chats.contacts().find((c) => c.name === 'fay.11');
  if (!contact || (await f.call('chats.start', { ref: contact.ref })).started !== true) throw new Error('fixture: Fay\'s local start failed');
  for (const aci of [erin, fay, gus, dora]) f.accounts.set(aci, [peerDevice({ aci })]);
}
/** The relay edge: a scenario may make it refuse (the returned map: aci -> HTTP status) a PUT /v1/messages/<aci>; everything else is the route it wraps. */
export function refusals(f) {
  const refuse = new Map(), route = f.h.hooks.route;
  f.h.hooks.route = (method, path, body) => {
    const aci = method === 'PUT' && path.startsWith('/v1/messages/') ? path.slice('/v1/messages/'.length) : null;
    return aci !== null && refuse.has(aci) ? json(refuse.get(aci), { error: { code: 'UNAVAILABLE', message: 'UNAVAILABLE', requestId: 'req-1' } }) : route(method, path, body);
  };
  return refuse;
}

export async function postFixture() {
  const f = await messagesFixture();
  await seedAudience(f);
  const refuse = refusals(f);
  const poster = postModule.createStoryPoster?.({ store: () => f.h.store(), ownAci: () => f.h.ctx.aci, now: () => f.h.clock.now,
    lane: () => f.messages.storyLane?.() ?? null, members: () => f.h.chats.members(),
    // The send deadline's timer never fires here: every fake relay answer settles (the deadline is the fake-lane test's).
    timer: () => () => {} }) ?? null;
  const handlers = boundaryModule.storiesBoundary(() => f.stories, () => poster);
  /** stories.post through the production dispatcher; resolves after every consumer settled. */
  const post = async (payload = movingDay) => {
    const answer = await dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel: 'stories.post', payload });
    await f.settled('story posted');
    return answer;
  };
  /** Every PUT /v1/messages/<aci> this computer sent whose items are stories (status + body). */
  const storyPuts = (aci) => f.puts(aci).filter((p) => p.body.messages.some((m) => m.type === 'story'));
  return { f, poster, post, refuse, storyPuts };
}
