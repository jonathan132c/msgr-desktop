// TEST BUILD ONLY (MSGR-23.22-DESKTOP): the story custom lists through the PRODUCTION path, composed as main.ts composes it, over the
// MSGR-23.20 post fixture (fixtures/stories/post-harness.mjs: a real encrypted store, the production initial-sync snapshot, real
// libsignal peers, a relay faked only at its HTTPS edge, the clock): story-lists.ts createStoryLists over that store, chats.ts members()
// and the linked aci; a second createStoryPoster with the `lists` port; and {...storiesBoundary, ...storyListsBoundary} reached only
// through the production dispatcher (security.ts dispatchCapability). Accounts as in post-harness: Alice (2 devices, a synced accepted
// conversation, "Alice Liddell"), Erin (a synced pending request this account accepted: "Erin Vale"), Fay (a contact started here:
// "fay.11"), Gus (accepted but blocked), Dora (pending), Cara (pending AND blocked), Bob (a contact with no chat), the "Book club" group
// and Note to Self. Every new module is read through the namespace, so this fixture still loads on a pre-fix base (no story-lists
// module, no storyListsBoundary, no `lists` poster port) for the retained red run: its calls then fail as refusals, not import errors.
import { readAccountState } from '../../../dist/main/account-sync-reducers.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import * as storiesBoundary from '../../../dist/main/stories-boundary.js';
import { chunkSnapshot, vector } from '../sync/phone.mjs';
import { entrypoint } from '../messages/harness.mjs';
import { alice, bob, cara, dora, erin, fay, gus, movingDay, postFixture } from './post-harness.mjs';

const listsModule = await import('../../../dist/main/story-lists.js').catch(() => ({}));
const listsBoundary = await import('../../../dist/main/story-lists-boundary.js').catch(() => ({}));
const postModule = await import('../../../dist/main/stories-post.js').catch(() => ({}));
export { alice, bob, cara, dora, erin, fay, gus, movingDay };
export const listsApi = Object.freeze({ ...listsModule });
const direct = (id, aci, title, requestState) => ({ id, kind: 'direct', recipientAci: aci, title, timerSeconds: 0, pinned: false, blocked: false, requestState });
const json = (status, value) => ({ status, body: new Uint8Array(Buffer.from(JSON.stringify(value))) });

/** The relay edge's refusal hook, installed over the fixture's own route (a scenario sets `refuse`: aci -> HTTP status for a PUT /v1/messages/<aci>). */
function refusing(f, refuse) {
  const route = f.h.hooks.route;
  f.h.hooks.route = (method, path, body) => {
    const aci = method === 'PUT' && path.startsWith('/v1/messages/') ? path.slice('/v1/messages/'.length) : null;
    return aci !== null && refuse.has(aci) ? json(refuse.get(aci), { error: { code: 'UNAVAILABLE', message: 'UNAVAILABLE', requestId: 'req-1' } }) : route(method, path, body);
  };
}

/** One launch's production composition over a messages fixture `f` (a relaunched one needs its own refusal hook; the first has post-harness's). */
function composeLaunch(f, refuse, relaunched = false) {
  if (relaunched) refusing(f, refuse);
  const lists = listsModule.createStoryLists?.({ store: () => f.h.store(), ownAci: () => f.h.ctx.aci, members: () => f.h.chats.members(), now: () => f.h.clock.now }) ?? null;
  if (lists) f.h.hooks.settled.push(() => lists.settled());
  const poster = postModule.createStoryPoster?.({ store: () => f.h.store(), ownAci: () => f.h.ctx.aci, now: () => f.h.clock.now,
    lane: () => f.messages.storyLane?.() ?? null, members: () => f.h.chats.members(), lists: () => lists, timer: () => () => {} }) ?? null;
  const handlers = Object.freeze({ ...storiesBoundary.storiesBoundary(() => f.stories, () => poster), ...(listsBoundary.storyListsBoundary?.(() => lists) ?? {}) });
  return { f, lists, poster, handlers };
}

export async function listFixture() {
  const base = await postFixture(), refuse = base.refuse;
  let launch = composeLaunch(base.f, refuse);
  /** Every dispatcher answer, as the renderer would receive it: { channel, json }. */
  const log = [];
  const call = async (channel, payload = {}) => {
    const answer = await dispatchCapability(launch.handlers, { senderUrl: entrypoint, entrypoint, channel, payload });
    log.push({ channel, json: JSON.stringify(answer) });
    return answer;
  };
  /** Every row of a count + index pair, through the dispatcher. */
  const rowsOf = async (count, row) => {
    const head = await call(count), out = [];
    for (let index = 0; index < head.count; index++) out.push(await call(row, { index }));
    return out;
  };
  const candidates = async () => (await rowsOf('stories.listCandidates', 'stories.listCandidate')).map(({ ref, name }) => ({ ref, name }));
  const lists = async () => (await rowsOf('stories.customLists', 'stories.customList')).map(({ ref, name, meta }) => ({ ref, name, meta }));
  const refsFor = async (names) => {
    const all = await candidates();
    return names.map((name) => { const c = all.find((x) => x.name === name); if (!c) throw new Error(`fixture: no candidate ${name}`); return c.ref; });
  };
  const h = {
    get f() { return launch.f; }, get service() { return launch.lists; }, get poster() { return launch.poster; }, get handlers() { return launch.handlers; },
    refuse, call, log, candidates, lists, refsFor,
    /** stories.createList through the dispatcher, naming the candidates by chat name. */
    async save(name, names) { return call('stories.createList', { name, refs: (await refsFor(names)).join(' ') }); },
    /** stories.post to a list ref (or 'my-story'); resolves after every consumer settled. */
    async postTo(audience, payload = movingDay) {
      const answer = await call('stories.post', { ...payload, audience });
      await launch.f.settled('story posted to a list');
      return answer;
    },
    /** Every PUT /v1/messages/<aci> this launch sent whose items are stories (status + body). */
    storyPuts: (aci) => launch.f.puts(aci).filter((p) => p.body.messages.some((m) => m.type === 'story')),
    /** A block this account recorded AFTER a list was saved: the converged block:<aci> account-state key blockDecides reads. */
    async block(aci) {
      const store = launch.f.h.store(), account = readAccountState(store);
      await store.put('profile', 'account-state', { ...account, versions: { ...account.versions, [`block:${aci}`]: [launch.f.h.clock.now, '1'] } });
    },
    /** A NEWER phone snapshot, through the production initial-sync path, that makes Fay a synced PENDING request (superseding her local start). */
    async pendingFromPhone(aci = fay, title = 'fay.11') {
      const state = JSON.parse(vector.snapshot);
      for (const g of state.groups) for (const m of g.members) if (m.aci === vector.ownAci) m.aci = launch.f.h.ctx.aci;
      state.conversations.push(direct('conv-erin', erin, 'Erin Vale', 'pending'), direct('conv-gus', gus, 'Gus Moor', 'accepted'), direct('conv-dora', dora, 'Dora Quinn', 'pending'),
        direct(`conv-${aci}`, aci, title, 'pending'));
      state.contacts.push({ aci: fay, numberHashes: [], username: 'fay.11' });
      await launch.f.h.deliver(await launch.f.h.frames(chunkSnapshot(Buffer.from(JSON.stringify(state), 'utf8'), { timestamp: vector.timestamp + 3 })));
      await launch.f.settled('newer snapshot applied');
    },
    /** Quit and relaunch over the same store: a fresh message path, a fresh story-lists service (a NEW per-launch key) and poster. */
    async relaunch() {
      const next = await launch.f.relaunch();
      launch = composeLaunch(next, refuse, true);
      return launch.f;
    },
    cleanup: () => launch.f.cleanup(),
  };
  return h;
}
