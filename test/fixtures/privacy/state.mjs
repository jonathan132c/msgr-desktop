// TEST BUILD ONLY (MSGR-16.1-DESKTOP): the privacy service and boundary composed exactly as main.ts composes them
// (createPrivacy over the same store, the linked state and account-sync emit), over the message path harness
// (fixtures/messages/harness.mjs: a real encrypted store linked by the production link flow, the retained MSGR-7.4-IOS snapshot
// whose settings say read receipts off, typing indicators on, number visible to my contacts, findable by nobody; real libsignal
// phone and peers, the real outbox / delivery session, initial sync, account sync, chat list, receipts and typing). FAKES: only
// the network edge and the clock. Every wait is on a production settled() signal.
import { createPrivacy } from '../../../dist/main/privacy.js';
import { privacyBoundary } from '../../../dist/main/privacy-boundary.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import { decodeAccountDocument, encodeAccountDocument } from '../../../dist/main/account-sync-codec.js';
import { accountView, applyAccountEvent } from '../../../dist/main/account-sync-reducers.js';
import { readPrivacySettings } from '../../../dist/main/privacy-state.js';
import { linkedStateRecordId, readApplied, syncNamespace } from '../../../dist/main/sync.js';
import { within } from '../unlink/harness.mjs';
import { alice, entrypoint, messagesFixture } from '../messages/harness.mjs';
import { textDoc } from '../messages/peers.mjs';

export { alice, entrypoint, textDoc };
export const ALICE = 'Alice Liddell';
/** The snapshot's settings (fixtures/sync/ios-vector.json) the fixture starts from. */
export const snapshot = Object.freeze({ readReceipts: false, typingIndicators: true, numberVisibility: 'myContacts', findByNumber: 'nobody' });
/** The phone's documents: the published privacySync (all four fields) and the desktop-proposed numberPrivacySync. */
export const phone = Object.freeze({
  privacy: (timestamp, { readReceipts = false, typingIndicators = true, linkPreviews = false, defaultTimerSeconds = 604800 } = {}) =>
    ({ v: 1, kind: 'privacySync', timestamp, readReceipts, typingIndicators, linkPreviews, defaultTimerSeconds }),
  number: (timestamp, { numberVisibility = 'myContacts', findByNumber = 'nobody' } = {}) => ({ v: 1, kind: 'numberPrivacySync', timestamp, numberVisibility, findByNumber }),
});

/** Composes the production privacy service + boundary over a messages fixture `f` (or a relaunched one). `withPrivacy` false = the base handler table. */
export function composePrivacy(f, { withPrivacy = true, phoneStore = null } = {}) {
  // A FIXTURE counterpart using the desktop's production reducers, NOT an iOS implementation. Its input still crosses real
  // libsignal sessions in both directions; keeping its ordering state lets convergence tests measure BOTH devices.
  if (phoneStore === null) {
    const records = new Map([[`${syncNamespace}/${linkedStateRecordId}`, structuredClone(readApplied(f.h.store()))]]);
    phoneStore = { get: (ns, id) => structuredClone(records.get(`${ns}/${id}`)),
      put: async (ns, id, value) => { records.set(`${ns}/${id}`, structuredClone(value)); } };
  }
  const phoneApply = (event) => applyAccountEvent({ store: phoneStore, ownAci: f.h.ctx.aci, history: null, activity: null }, event);
  const service = createPrivacy({ store: () => f.h.store(), linked: () => true, now: () => f.h.clock.now, emit: (event) => f.h.account.emit(event) });
  const handlers = Object.freeze({ ...f.handlers, ...(withPrivacy ? privacyBoundary(() => service) : {}) });
  const call = (channel, payload = {}, senderUrl = entrypoint) => dispatchCapability(handlers, { senderUrl, entrypoint, channel, payload });
  return {
    f, service, handlers, call,
    status: () => call('privacy.status'),
    set: (setting, value) => call('privacy.set', { setting, value }),
    /** The documents the phone decrypts from this computer since its last read, parsed. */
    phoneGets: async () => {
      const texts = await f.h.phoneReads();
      for (const text of texts) { const event = decodeAccountDocument(Buffer.from(text)); if (event) await phoneApply(event); }
      return texts.map((text) => JSON.parse(text));
    },
    async phoneChanges(events, { deliver = true } = {}) { for (const event of events) await phoneApply(event); if (deliver) await f.h.phoneSends(events); },
    phoneView: () => accountView(phoneStore),
    phoneSettings: () => readPrivacySettings(phoneStore),
    /** The production account-state apply of `event`, as sync.ts hands a decrypted own-device document to it (on the lane). */
    phoneApplies: (event) => () => f.h.account.apply({}, encodeAccountDocument(event)),
    async settled(name) { await within(service.settled(), `privacy: ${name}`, 60_000); await f.settled(name); },
    async relaunch() { await within(service.settled(), 'privacy settled before relaunch', 60_000); const g = await f.relaunch(); return composePrivacy(g, { withPrivacy, phoneStore }); },
    /** Settles every privacy write still in flight (fixture-cleanup.test.mjs rule), THEN the message path's own cleanup. */
    async cleanup() { await within(service.settled(), 'privacy writes settled before cleanup', 60_000); return f.cleanup(); },
  };
}
/** A started message path with the privacy service; the phone has read everything sent so far. */
export async function privacyFixture(options = {}) {
  const { withPrivacy = true, ...rest } = options;
  const f = await messagesFixture(rest);
  try { const p = composePrivacy(f, { withPrivacy }); await f.h.phoneReads(); return p; } catch (error) { await f.cleanup(); throw error; }
}
