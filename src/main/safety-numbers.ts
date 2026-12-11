import type { VerifySync } from './account-sync-codec.js';
import { readAccountState, verifyKey } from './account-sync-reducers.js';
import type { EmitResult } from './account-sync.js';
import type { ChatMember } from './chats.js';
import { safetyFingerprint, type PeerSessions } from './link-native.js';
import { readMessagesProgress } from './messages.js';
import { encodeQr, qrRows } from './qr.js';
import { isLowerUuid, strictBase64, type WireBundle } from './sync-codec.js';
import type { Ready } from './sync.js';
import type { DeviceAuth } from './unlink.js';

/**
 * Safety numbers (MSGR-15.2-DESKTOP), main process only, the ONE owner of the verification policy. The fingerprint and QR
 * payload are msgr-ios docs/safety-numbers.md (MSGR-2.7-IOS), computed by link-native.ts safetyFingerprint (libsignal).
 *   - verified: the account-state key verify:<peer aci> (account-sync-reducers.ts, last-writer-wins, synced as the
 *     desktop-PROPOSED verifySync) names the identity key this account verified; the peer is VERIFIED while that key equals
 *     its pinned identity (link-native.ts peer-identity/<aci>) and no change is open, and PREVIOUSLY VERIFIED while it is set.
 *   - a change: when a previously verified peer's key differs from the pinned one (a GET /v1/keys bundle refused
 *     `foreign-identity`, or a 1:1 message refused `identity`), ONE sealed record inbox/peer-identity-change/<aci>
 *     {format: msgr-identity-change/1, candidate (the new key's base64, '' until a bundle names it), at} is written. While it
 *     is open, messages.ts holds EVERY 1:1 seal to that peer (held(): text, attachment, edit, receipt, typing, a group
 *     hand-off), its entries retained, never sealed, nothing sent. A candidate-less change asks the server for the peer's
 *     device-1 bundle on the next send (a failed fetch is an offline seal: the drain stops and backs off): a different key becomes the candidate; the pinned key again closes the record (the
 *     server confirms no change; nothing is trusted). A peer never verified keeps the 14.1 behavior (refused, retired).
 *   - accept(ref, digits): the ONE deliberate re-pin. Only the stored candidate is pinned (never a renderer value, never the
 *     server's key of the moment), and only when `digits` is exactly the safety number computed for it now (the one the user
 *     was shown): on the messages lane it re-pins that key, drops the peer's sessions (fresh bundles under it on the next send)
 *     and closes the record, then the retained entries drain (release). A bundle under a THIRD key is a new change, held
 *     again. Accept is not Verify: the badge stays off until Mark as verified.
 *   - verify(ref, digits): Mark as verified, only for the PINNED key whose number is `digits`, with no change open: ONE
 *     verifySync {peerAci, identityKey} through account-sync.ts emit (applied locally first, then one sealed own-device send).
 *   - verifiedPeers(acis) (MSGR-30.3-DESKTOP): the chat list's verified badge. It answers the subset of `acis` whose status() would be
 *     'verified' right now, by the SAME rule (stateOf), from ONE account-state read and without the chat list; the peer layer is built
 *     only once a candidate has a verify key (MSGR-11.243-DESKTOP nits 1 + 2); a peer it cannot read is simply not verified.
 * No camera, no scan input: comparing is the phone's (it scans this QR). Refs are the chat list's opaque row refs, direct
 * chats only, refused whole on doubt. Nothing logs; no key, aci or conversation id leaves through status().
 */
export const changeNamespace = 'inbox', changeFormat = 'msgr-identity-change/1';
export const changeRecordId = (peerAci: string) => `peer-identity-change/${peerAci}`;
export type SafetyState = 'unavailable' | 'unverified' | 'verified' | 'changed';
export type SafetyView = Readonly<{ state: SafetyState; digits: string; qr: string }>;
/** What messages.ts consults on its lane (never re-entering it). */
/**
 * held(): false = clear; 'held' = the change is open (sends wait); 'offline' = open AND its candidate-less bundle could not be
 * fetched now (sends wait; messages.ts treats it as an offline seal: the drain stops and the item cools down).
 */
export type Hold = false | 'held' | 'offline';
export interface SafetyGate {
  /** Truthy while the peer's change is open (sends wait); resolves a candidate-less change from the server's bundle first. */
  held(peerAci: string): Promise<Hold>;
  /** A key other than the pinned one was seen (null: a refused message, key unknown); true when it is (now) a recorded change. */
  changed(peerAci: string, candidate: Uint8Array | null): Promise<boolean>;
}
export interface SafetyPorts {
  ready(): Ready | null;
  peers(ready: Ready): Pick<PeerSessions, 'pinnedIdentity' | 'repin'> | null;
  fetchBundle(auth: DeviceAuth, aci: string, deviceId: number): Promise<WireBundle | null>;
  members(): readonly ChatMember[];
  emit(event: VerifySync): Promise<EmitResult>;
  /** The messages lane (sync.ts exclusive): accept's re-pin never interleaves with a seal. */
  exclusive<T>(work: () => Promise<T>): Promise<T>;
  /** messages.ts resume(): the held entries drain once the change is accepted. */
  release(): Promise<void>;
  now(): number;
}
export interface SafetyNumbers extends SafetyGate {
  /**
   * MSGR-30.3-DESKTOP (main process only; the chat list's verified badge): the subset of `acis` whose status() is 'verified' now:
   * a lowercase-uuid peer other than this account, with a pinned key, no change open and verify:<aci> equal to that key. ONE
   * account-state read per call (the candidates' verify keys come from it) and no chat list (never ports.members()); the peer layer
   * (ports.peers) is built only once a candidate has a verify key, so a poll with nobody verified builds none (MSGR-11.243-DESKTOP); each peer fails closed on its own (an off-schema change record
   * unverifies that peer only), and an unready store or unreadable account state verifies nobody.
   */
  verifiedPeers(acis: readonly string[]): ReadonlySet<string>;
  status(ref: string): SafetyView;
  verify(ref: string, digits: string): Promise<boolean>;
  accept(ref: string, digits: string): Promise<boolean>;
}
type Change = { format: typeof changeFormat; candidate: string; at: number };

const refused = () => new Error('safety refused');
const b64 = (key: Uint8Array) => Buffer.from(key).toString('base64');
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** missing / closed (null) -> null; off-schema -> throws (fail closed: a send holds, nothing is overwritten by accept). */
export function readChange(store: Ready['store'], peerAci: string): Change | null {
  const v = store.get(changeNamespace, changeRecordId(peerAci));
  if (v === undefined || v === null) return null;
  if (!isObject(v) || Object.keys(v).join() !== 'format,candidate,at' || v.format !== changeFormat || typeof v.candidate !== 'string'
    || (v.candidate !== '' && strictBase64(v.candidate, 33) === null) || !Number.isSafeInteger(v.at)) throw new Error('identity change unreadable');
  return v as Change;
}
/** The 60 digits as the 12 groups of 5 docs/safety-numbers.md shows. */
export const digitGroups = (digits: string): string[] => (/^\d{60}$/.test(digits) ? digits.match(/\d{5}/g) ?? [] : []);

export function createSafetyNumbers(ports: SafetyPorts): SafetyNumbers {
  const verifiedKey = (r: Ready, aci: string) => readAccountState(r.store).versions[verifyKey(aci)]?.[1] ?? '';
  const put = (r: Ready, aci: string, value: Change | null) => r.store.put(changeNamespace, changeRecordId(aci), value);
  /** THE state rule status() answers and the chat list's badge (verifiedPeers) reads, so the two can never disagree. */
  // `verified` is read lazily: only when no change is open and a key is pinned (an unreadable account state never hides a change).
  const stateOf = (verified: () => string, pinned: Uint8Array | null, change: Change | null): SafetyState =>
    change ? 'changed' : !pinned ? 'unavailable' : verified() === b64(pinned) ? 'verified' : 'unverified';
  const peerOf = (ref: string): string => {
    const m = typeof ref === 'string' && /^[0-9a-f]{32}$/.test(ref) ? ports.members().find((x) => x.row.ref === ref) : undefined;
    if (!m || m.row.kind !== 'direct' || !isLowerUuid(m.aci)) throw refused();
    return m.aci;
  };
  // status() is polled (safety.js every 3 s) while its inputs rarely change: each number (60 digits + QR rows) is derived once
  // per (own aci, own PUBLIC key, peer aci, peer key) and kept in a small bounded map (public values only; no private key read).
  const memo = new Map<string, Readonly<{ digits: string; qr: string }>>(), memoMax = 16;
  /** The safety number + QR matrix of this account and the peer under `remoteKey`, or null. */
  const fingerprint = (r: Ready, aci: string, remoteKey: Uint8Array) => {
    const own = r.ctx.identityPublicKey(), key = `${r.ctx.aci}.${b64(own)}.${aci}.${b64(remoteKey)}`, hit = memo.get(key);
    if (hit) return hit;
    const f = safetyFingerprint({ aci: r.ctx.aci, identityKey: own }, { aci, identityKey: remoteKey });
    if (!f) return null;
    const view = Object.freeze({ digits: f.displayable, qr: qrRows(encodeQr(f.scannable)) });
    memo.set(key, view);
    for (const old of [...memo.keys()].slice(0, Math.max(0, memo.size - memoMax))) memo.delete(old);
    return view;
  };
  const gate: SafetyGate = {
    async held(aci) {
      const r = ports.ready();
      if (!r) return false;
      let change: Change | null;
      try { change = readChange(r.store, aci); } catch { return 'held'; }
      if (!change) return false;
      if (change.candidate !== '') return 'held';
      const pinned = ports.peers(r)?.pinnedIdentity(aci) ?? null;
      if (!pinned) return 'held';
      // A failed fetch is an offline seal to messages.ts (the drain stops, the item backs off), never a refetch per held item.
      const bundle = await ports.fetchBundle(r.ctx.deviceAuth(), aci, 1).catch(() => null);
      if (!bundle) return 'offline';
      if (pinned.equals(bundle.identityKey)) { await put(r, aci, null); return false; }
      await put(r, aci, { format: changeFormat, candidate: b64(bundle.identityKey), at: change.at });
      return 'held';
    },
    async changed(aci, candidate) {
      const r = ports.ready();
      if (!r || !isLowerUuid(aci)) return false;
      let previously: boolean, change: Change | null;
      // Fails closed: an unreadable account state or change record holds (never trusted, never silently retired).
      try { previously = verifiedKey(r, aci) !== ''; change = readChange(r.store, aci); } catch { return true; }
      if (!previously) return false;
      const pinned = ports.peers(r)?.pinnedIdentity(aci) ?? null;
      if (candidate !== null && pinned?.equals(Buffer.from(candidate))) return false;
      const next = candidate === null ? change?.candidate ?? '' : b64(candidate);
      if (change?.candidate !== next) await put(r, aci, { format: changeFormat, candidate: next, at: change?.at ?? ports.now() });
      return true;
    },
  };
  return Object.freeze({
    ...gate,
    status(ref: string): SafetyView {
      const aci = peerOf(ref), r = ports.ready(), none: SafetyView = Object.freeze({ state: 'unavailable', digits: '', qr: '' });
      if (!r) return none;
      const pinned = ports.peers(r)?.pinnedIdentity(aci) ?? null, change = readChange(r.store, aci);
      const shown = change ? strictBase64(change.candidate, 33) : pinned;
      const state = stateOf(() => verifiedKey(r, aci), pinned, change);
      const f = shown ? fingerprint(r, aci, shown) : null;
      return Object.freeze({ state, digits: f?.digits ?? '', qr: f?.qr ?? '' });
    },
    verifiedPeers(acis: readonly string[]): ReadonlySet<string> {
      const out = new Set<string>(), r = ports.ready();
      if (!r) return out;
      let versions: ReturnType<typeof readAccountState>['versions'], peers: ReturnType<SafetyPorts['peers']> | undefined;
      try { versions = readAccountState(r.store).versions; } catch { return out; }
      for (const aci of acis) {
        // Only a peer with a verify:<aci> key can be verified; skipping the rest keeps an idle poll to the account-state read.
        // MSGR-11.243-DESKTOP nits 1 + 2: that key is the value already read (never a second account-state read per candidate), and
        // the peer layer is built on the FIRST such candidate, so a poll with nobody verified builds none. `out` is still empty at
        // that point, so a layer that is missing or throws answers exactly what it did before (nobody).
        const key = isLowerUuid(aci) && aci !== r.ctx.aci ? versions[verifyKey(aci)]?.[1] : undefined;
        if (!key) continue;
        if (peers === undefined) { try { peers = ports.peers(r); } catch { return out; } }
        if (!peers) return out;
        try { if (stateOf(() => key, peers.pinnedIdentity(aci), readChange(r.store, aci)) === 'verified') out.add(aci); } catch { /* fail closed for this peer only */ }
      }
      return out;
    },
    async verify(ref: string, digits: string): Promise<boolean> {
      const aci = peerOf(ref), r = ports.ready();
      if (!r || typeof digits !== 'string') return false;
      const pinned = ports.peers(r)?.pinnedIdentity(aci) ?? null, stored = readAccountState(r.store).versions[verifyKey(aci)];
      // Only the pinned key whose number was displayed, and never while a change is open (Accept it first).
      if (!pinned || readChange(r.store, aci) || fingerprint(r, aci, pinned)?.digits !== digits) throw refused();
      if (stored?.[1] === b64(pinned)) return true;
      const outcome = await ports.emit({ v: 1, kind: 'verifySync', timestamp: Math.max(ports.now(), (stored?.[0] ?? 0) + 1), peerAci: aci, identityKey: b64(pinned) });
      if (outcome === 'refused') throw refused();
      return true;
    },
    async accept(ref: string, digits: string): Promise<boolean> {
      const aci = peerOf(ref);
      const done = await ports.exclusive(async () => {
        const r = ports.ready(), peers = r ? ports.peers(r) : null;
        if (!r || !peers) return false;
        const change = readChange(r.store, aci), candidate = change ? strictBase64(change.candidate, 33) : null;
        // The candidate the user was shown, re-derived here: a key that changed again since is refused (shown anew).
        if (!change) return false;
        if (!candidate || typeof digits !== 'string' || fingerprint(r, aci, candidate)?.digits !== digits) throw refused();
        const progress = readMessagesProgress(r.store), devices = [...new Set([...(progress.devices[aci] ?? [1]), ...(progress.refresh[aci] ?? [])])];
        if (!(await peers.repin(aci, candidate, devices))) throw refused();
        await put(r, aci, null);
        return true;
      });
      if (done) await ports.release();
      return done;
    },
  });
}
