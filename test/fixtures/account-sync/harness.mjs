// TEST BUILD ONLY (MSGR-12.11-DESKTOP): the account-state sync composed as main.ts composes it (fixtures/sync/harness.mjs with
// `account: true`): the delivery session's received hook reaches the initial sync, which stays the ONE decryptor and hands
// every account document to account-sync.ts through its `account` port; answers fan out to both coordinators; outbound
// changes are sealed on the initial sync's serial queue (`exclusive`). Real encrypted store, real libsignal on both ends, the
// real on-device history (search.ts) and chat activity (chats.ts) writers; fakes only at the network, clock and timer edges.
// Every wait is on a production settled() signal, bounded and named.
import { syncHarness } from '../sync/harness.mjs';
import { vector as snapshotVector } from '../sync/phone.mjs';
import { canonical } from './phone.mjs';

/**
 * Linked, the initial snapshot applied (so the phone-synced rows exist: conv-alice etc.) and a Signal session both ways
 * (the phone read this computer's snapshot request, so it can seal to this computer and decrypt what it sends).
 */
export async function pairedHarness(options = {}) {
  const h = await syncHarness({ ...options, account: true });
  await h.sync.start(); await h.settled('snapshot request flushed');
  await h.phoneReads();
  await h.deliver(await h.frames(snapshotVector.chunks));
  return withAccountHelpers(h);
}
/**
 * Linked, but nothing exchanged with the phone yet (no snapshot request, so this computer holds NO session to it): the first
 * outbound change must install one from a GET /v1/keys bundle, which needs the relay.
 */
export async function unpairedHarness(options = {}) {
  return withAccountHelpers(await syncHarness({ ...options, account: true }));
}
/** Adds the account-sync helpers to a (restarted) harness. */
export function withAccountHelpers(h) {
  return Object.assign(h, {
    /** The phone seals each event (object or exact document text) to this computer as one pushed `sync` frame. */
    async phoneFrames(docs, options) { return h.frames(docs.map((d) => (typeof d === 'string' ? d : canonical(d))), options); },
    /** The phone sends these documents, in order; resolves once persisted, acknowledged and applied. */
    async phoneSends(docs, options) { await h.deliver(await h.phoneFrames(docs, options)); },
    /** A restart that keeps the account-sync composition. */
    async relaunch(options = {}) { return withAccountHelpers(await h.restart(options)); },
    /** Puts of the account-state record (one per applied change). */
    accountPuts: () => h.puts.filter((p) => p.ns === 'profile' && p.id === 'account-state').length,
  });
}
