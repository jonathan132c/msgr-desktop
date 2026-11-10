// TEST BUILD ONLY (MSGR-14.9-DESKTOP): the disappearing-message scheduler, timer service and boundary composed exactly as
// main.ts composes them (createDisappearing over the same store, search history, chat list and account-sync emit), over the
// message path harness (fixtures/messages/harness.mjs: a real encrypted store linked by the production link flow, the retained
// MSGR-7.4-IOS snapshot, real libsignal phone and peers, the real outbox / delivery session, initial sync, account sync, chat
// list and search writers). FAKES: only the network edge, the clock and the scheduler's interval port (armed here, fired only
// by advance(): the production sweep callback, as setInterval would call it). Every wait is on a production settled() signal.
import { attachmentNamespace, attachmentRecordId } from '../../../dist/main/attachments.js';
import { thumbNamespace, thumbRecordId } from '../../../dist/main/attachment-thumbs.js';
import { createDisappearing } from '../../../dist/main/disappearing.js';
import { disappearingBoundary } from '../../../dist/main/disappearing-boundary.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import { alice, entrypoint, messagesFixture } from '../messages/harness.mjs';
import { textDoc } from '../messages/peers.mjs';
import { within } from '../unlink/harness.mjs';

export { alice, entrypoint };
export const ALICE = 'Alice Liddell', GROUP = 'Book club';
export const HOUR = 3_600_000;

/** Composes the production disappearing service + boundary over a messages fixture `f` (or a relaunched one). */
export function composeDisappearing(f, wrapStore = (store) => store) {
  const intervals = [];
  const store = wrapStore(f.h.store());
  const service = createDisappearing({ store: () => store, linked: () => true, now: () => f.h.clock.now, search: () => f.h.search,
    chats: () => f.h.chats, emit: (event) => f.h.account.emit(event) });
  service.start((fn, ms) => { const t = { fn, ms, next: f.h.clock.now + ms, cancelled: false }; intervals.push(t); return () => { t.cancelled = true; }; });
  const handlers = Object.freeze({ ...f.handlers, ...disappearingBoundary(() => service) });
  const call = (channel, payload = {}, senderUrl = entrypoint) => dispatchCapability(handlers, { senderUrl, entrypoint, channel, payload });
  const d = {
    f, service, intervals, handlers, call,
    /** Moves the controlled clock by `ms`; every interval tick now due fires its OWN production callback; resolves once the sweeps settled. */
    async advance(ms) {
      f.h.clock.now += ms;
      let fired = 0;
      for (const t of intervals) while (!t.cancelled && t.next <= f.h.clock.now) { t.next += t.ms; t.fn(); fired++; }
      await within(service.settled(), 'scheduled disappearing sweep settled', 60_000); await f.settled('sweep settled');
      return fired;
    },
    /** Alice (device 1) sends `docs` to this computer, each in its own frame, through the production receive path. */
    async fromAlice(...docs) {
      const a1 = f.device(alice, 1);
      // Keep the ratchet across calls: reinstalling the published bundle reuses an already-consumed one-time prekey.
      if (!a1.hasSession(f.me())) await f.pairWith(a1);
      for (const doc of docs) await f.deliver([await f.frame(a1, doc)]);
    },
    textDoc,
    /** The chat list row titled `title` (production chats.list). */
    async row(title) { const s = await f.call('chats.status'); for (let index = 0; index < s.rows; index++) { const r = await f.call('chats.list', { index }); if (r.title === title) return r; } return null; },
    /** Writes the two sealed attachment records the production receive path keeps for `messageRef` (pointer + thumbnail). */
    async attach(messageRef, marker) {
      await f.h.store().put(attachmentNamespace, attachmentRecordId(messageRef), { format: 'fixture-pointer', marker });
      await f.h.store().put(thumbNamespace, thumbRecordId(messageRef), { format: 'fixture-thumb', marker });
    },
    records: (messageRef) => [f.h.store().get(attachmentNamespace, attachmentRecordId(messageRef)), f.h.store().get(thumbNamespace, thumbRecordId(messageRef))],
    /** The documents the phone decrypts from this computer since its last read, parsed. */
    phoneGets: async () => (await f.h.phoneReads()).map((t) => JSON.parse(t)),
    async relaunch() { service.stop(); await within(service.settled(), 'disappearing sweep before relaunch', 60_000); const g = await f.relaunch(); return composeDisappearing(g, wrapStore); },
    cleanup: async () => { service.stop(); await within(service.settled(), 'disappearing sweep before cleanup', 60_000); return f.cleanup(); },
  };
  return d;
}
/** A started message path with the disappearing service; the phone has read everything sent so far. */
export async function disappearingFixture(options, wrapStore) {
  const f = await messagesFixture(options);
  try { const d = composeDisappearing(f, wrapStore); await f.h.phoneReads(); return d; } catch (error) { await f.cleanup(); throw error; }
}
