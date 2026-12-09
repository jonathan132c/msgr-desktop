// TEST BUILD ONLY (MSGR-23.21-DESKTOP): posting a PHOTO or VIDEO story through the PRODUCTION path, composed as main.ts composes it:
//   stories.pickMedia -> story-media-boundary.ts -> story-media.ts (the picked file read by attachment-ports.ts readPicked, a photo
//   stripped and a video measured by media-decoder.ts createMediaDecoder over the media worker's own prepareMedia) and
//   stories.postMedia -> stories-post.ts postMedia -> attachments.ts uploadStory (the MSGR-14.10 path: sealed with the chunked AEAD, POST
//   /v1/attachments/upload-url, the signed PUT over the production signedTransfer) -> stories-post's fan-out -> messages.ts storyLane()
//   (real libsignal peer sessions) -> delivery.ts sendNow -> the relay, through the production dispatcher (security.ts dispatchCapability).
// Built on fixtures/attachments/harness.mjs attachmentsFixture (real encrypted store, real libsignal peers, the production attachment
// routes, signedTransfer over the fake object store, production readPicked / media decoder) and the SAME audience as the text-story
// harness (post-harness.mjs seedAudience): Alice (accepted, 2 devices), Erin (accept: key), Fay (local start) are the three recipients;
// Gus (blocked) and Dora (pending) are controls. FAKES only at the edges: the relay's routes (`refuse`: aci -> status for a PUT
// /v1/messages/<aci>; `uploadRefusal.status` for POST /v1/attachments/upload-url), the object store behind the signed URLs, the OS dialog
// (a scripted path or a cancel) and the clock / the story send deadline's timer (`timers`, fired by the scenario, never by a sleep).
// Modules are read through namespaces so this fixture loads on a pre-fix base (no story-media module) for the retained red run: the
// tests then fail by assertion.
import { writeFile } from 'node:fs/promises';
import { readPicked } from '../../../dist/main/attachment-ports.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import * as storiesBoundary from '../../../dist/main/stories-boundary.js';
import { attachmentsFixture } from '../attachments/harness.mjs';
import { entrypoint } from '../messages/harness.mjs';
import { within } from '../unlink/harness.mjs';
import { alice, bob, cara, dora, erin, fay, gus, refusals, seedAudience } from './post-harness.mjs';

const mediaModule = await import('../../../dist/main/story-media.js').catch(() => ({}));
const mediaBoundary = await import('../../../dist/main/story-media-boundary.js').catch(() => ({}));
const postModule = await import('../../../dist/main/stories-post.js').catch(() => ({}));
const listsModule = await import('../../../dist/main/story-lists.js').catch(() => ({}));
const listsBoundary = await import('../../../dist/main/story-lists-boundary.js').catch(() => ({}));
export { alice, bob, cara, dora, erin, fay, gus };
const json = (status, value) => ({ status, body: new Uint8Array(Buffer.from(JSON.stringify(value))) });

export async function mediaFixture(options = {}) {
  const a = await attachmentsFixture(options), f = a.f;
  await seedAudience(f);
  const refuse = refusals(f);
  // POST /v1/attachments/upload-url may be refused by a scenario (status), and every attempt is counted, refused or not.
  const uploadRefusal = { status: null, attempts: 0 }, route = a.h.hooks.route;
  a.h.hooks.route = (method, path, body) => {
    if (method === 'POST' && path === '/v1/attachments/upload-url') {
      uploadRefusal.attempts++;
      if (uploadRefusal.status !== null) return json(uploadRefusal.status, { error: { code: 'UNAVAILABLE', message: 'UNAVAILABLE', requestId: 'req-1' } });
    }
    return route(method, path, body);
  };
  // The scripted OS dialog: the path the user "chooses" (null = cancel), and each filter the main process asked for.
  const dialog = { path: null, filters: [] };
  const storyMedia = mediaModule.createStoryMedia?.({ pick: async (filter) => { dialog.filters.push(filter); return dialog.path; }, read: (path) => readPicked(path, options?.pickedDeps),
    // `options.wrapStoryMedia(media)` observes the worker port the picker is handed (the service unchanged).
    media: options?.wrapStoryMedia?.(a.media) ?? a.media }) ?? null;
  // The story send deadline's timer: never fires on its own; a scenario fires the captured callbacks to expire a stalled send.
  // Each timer is tagged with the aci of the send it bounds (the poster arms it synchronously right after lane.send), so a scenario expires
  // exactly one recipient's stalled send; `stall` names the acis whose send never answers (a socket that accepted and went quiet).
  const timers = [], stall = new Set(), stalled = [];
  let sending = '';
  const lane = () => {
    const real = f.messages.storyLane?.() ?? null;
    return real && { ...real, send: (input) => { sending = input.destinationAci; if (stall.has(sending)) { stalled.push(sending); return new Promise(() => {}); } return real.send(input); } };
  };
  const lists = listsModule.createStoryLists?.({ store: () => f.h.store(), ownAci: () => f.h.ctx.aci, members: () => f.h.chats.members(), now: () => f.h.clock.now }) ?? null;
  const poster = postModule.createStoryPoster?.({ store: () => f.h.store(), ownAci: () => f.h.ctx.aci, now: () => f.h.clock.now, lane,
    members: () => f.h.chats.members(), lists: () => lists, media: () => storyMedia, upload: (m, signal) => a.attachments.uploadStory(m, signal),
    timer: (fn, ms) => { const entry = { fn, ms, aci: sending, live: true }; timers.push(entry); return () => { entry.live = false; }; } }) ?? null;
  const handlers = Object.freeze({ ...a.handlers, ...storiesBoundary.storiesBoundary(() => f.stories, () => poster), ...(lists ? listsBoundary.storyListsBoundary?.(() => lists) ?? {} : {}),
    ...(mediaBoundary.storyMediaBoundary?.(() => storyMedia, () => poster) ?? {}) });
  const call = (channel, payload = {}) => dispatchCapability(handlers, { senderUrl: entrypoint, entrypoint, channel, payload });
  const m = {
    a, f, storyMedia, poster, handlers, call, refuse, uploadRefusal, dialog, timers, lists,
    /** Writes `bytes` as the user's file `name` and returns its path (what the scripted dialog will name). */
    async file(name, bytes) { const path = a.userFile(name); await writeFile(path, bytes); return path; },
    /** stories.pickMedia through the dispatcher with the dialog scripted to `path` (null = the user cancels). */
    async pick(kind, path) { dialog.path = path; return call('stories.pickMedia', { kind }); },
    /** stories.postMedia through the dispatcher; resolves after every consumer settled. */
    async post(media, { caption = '', audience = 'my-story' } = {}) {
      const answer = await call('stories.postMedia', { media, caption, audience });
      await f.settled('story media posted');
      return answer;
    },
    /** Every PUT /v1/messages/<aci> this computer sent whose items are stories (status + body). */
    storyPuts: (aci) => f.puts(aci).filter((p) => p.body.messages.some((x) => x.type === 'story')),
    /** The object store's PUT / GET request bodies and the relay's upload-url route calls (what leaves for the attachment path). */
    objectPuts: () => a.store.calls.filter((c) => c.method === 'PUT'), objectGets: () => a.store.calls.filter((c) => c.method === 'GET'),
    uploadUrlCalls: () => a.routeCalls.filter((c) => c.method === 'POST' && c.path === '/v1/attachments/upload-url'),
    /** The story document `device` decrypts, parsed (its raw text too, for key order). */
    async storyDocs(device) { return (await f.reads(device)).filter((d) => d.type === 'story').map((d) => ({ ...JSON.parse(d.text), raw: d.text })); },
    stall, stalled,
    /** Resolves once a live story-send deadline timer armed for `aci`'s send exists (bounded, named): the stalled send is in flight. */
    untilTimer: (aci, name = `a send deadline armed for ${aci}`) => within((async () => { while (!timers.some((t) => t.live && t.aci === aci)) await new Promise((resolve) => { setImmediate(resolve); }); })(), name, 20000),
    /** Fires `aci`'s live deadline timer once: its stalled send expires on the injected timer, the other recipients' sends are untouched. */
    expire(aci) { for (const t of timers) if (t.live && t.aci === aci) { t.live = false; t.fn(); } },
    async cleanup() { storyMedia?.reset(); await a.cleanup(); },
  };
  return m;
}
