import { createHash } from 'node:crypto';
import { decodeEnvelope, decodeErrorCode, decodeLinkResponse, decodePlaintext, encodeLinkRequest, linkUri,
  type ProvisioningPlaintext } from './link-codec.js';
import { linkedDeviceNamespace, linkedDeviceRecord, linkedDeviceRecordId, readLinkedDevice, type LinkedDeviceContext,
  type LinkedDeviceStore } from './identity-adapter.js';
import type { EphemeralProvisioningKey, HistoryDecisionKey, LinkNative } from './link-native.js';
import { encodeQr, qrRows } from './qr.js';

/**
 * The desktop link flow (MSGR-12.6-DESKTOP): the new-device side of phone-QR provisioning, ending at authenticated,
 * encrypted provisioning and `ready-for-initial-sync`. It publishes no prekeys, applies no initial state and sends
 * nothing (MSGR-12.5/12.7/12.12-DESKTOP own those). Steps:
 *   1. newCode(): a fresh native ephemeral key, a fresh provisioning address from the server socket, and the QR
 *      msgr://link?address=…&key=…; the previous code's key is discarded and its socket closed, so it can never open
 *      an envelope again ("Show a new code" invalidates the old code).
 *   2. The relayed envelope is opened natively and validated (v/aci/identityKeyPair/linkCode/optional profileKey).
 *      Tampered, expired (older than codeLifetimeMs on the injected clock) or replayed envelopes cannot link. A code nobody
 *      scanned expires on the injected timer after codeLifetimeMs (MSGR-11.59-DESKTOP), not only when the server closes it.
 *   3. registrationId and the device password are generated natively; PUT /v1/devices/link spends the one-time link code.
 *   4. The returned {aci, deviceId} is validated (same account as the envelope) BEFORE anything is written; then one
 *      atomic encrypted-store put commits the linked identity + device auth, and the state is ready-for-initial-sync.
 * MSGR-12.8-DESKTOP deliberately revises step 2's key lifecycle, only when a `history` port is composed: the provisioning
 * key is still discarded after its one envelope (it never opens a second PROVISIONING envelope), but a separate holder of
 * the same link-session key that opens at most ONE history decision envelope (HKDF info `msgr-history-transfer`), plus the
 * still-open provisioning channel, are handed to the history import once linked; it owns their discard/close (decision,
 * timeout, stop, wipe). A failed link hands nothing over: the holder is discarded and the channel closed.
 * The user types nothing: no secret or credential ever comes from the renderer. Nothing here logs, and status()
 * carries only a state, a reason code and the QR matrix, never key material or the link code.
 */
export const linkStates = Object.freeze(['unconfigured', 'connecting', 'waiting', 'linking', 'ready-for-initial-sync', 'failed'] as const);
export type LinkState = (typeof linkStates)[number];
export const linkReasons = Object.freeze(['', 'device-limit', 'expired', 'replayed', 'invalid-envelope', 'account-mismatch',
  'network', 'server', 'store', 'already-linked', 'store-unavailable'] as const);
export type LinkReason = (typeof linkReasons)[number];
/** The refusal copy the link screen shows for an account at the 5-device limit. */
export const deviceLimitMessage = 'This account already has 5 linked devices';
/** A code is good for ten minutes: the server closes an unprovisioned socket after the same time. */
export const codeLifetimeMs = 10 * 60 * 1000;
/** The device name sent on PUT /v1/devices/link: the product name only (no host or user name). */
export const defaultDeviceName = 'Messenger Desktop';

export interface ProvisioningChannel {
  /** The address the server allocated (first socket frame). */
  readonly address: string;
  /** Resolves with each later frame (the relayed envelope) in order; never rejects. */
  next(): Promise<string | null>;
  close(): void;
}
export interface LinkPorts {
  native: LinkNative;
  /** Opens a provisioning socket and resolves once the server sent its {address} frame. */
  openChannel(): Promise<ProvisioningChannel>;
  /** PUT /v1/devices/link with `body`; resolves with the HTTP status and response bytes. */
  putLink(body: string): Promise<{ status: number; body: Uint8Array }>;
  store: LinkedDeviceStore;
  now(): number;
  /**
   * MSGR-11.59-DESKTOP: arms a one-shot timer (`fire` after `ms`) and returns its cancel. REQUIRED: each waiting code expires
   * on it after codeLifetimeMs locally, so the screen never depends on the server closing the socket (a composition without
   * it does not compile, rather than quietly never expiring).
   */
  timer(ms: number, fire: () => void): () => void;
  deviceName?: string;
  /** Called once the flow reaches ready-for-initial-sync by linking (MSGR-12.9-DESKTOP starts its revocation watcher). */
  onLinked?: () => void;
  /**
   * MSGR-12.8-DESKTOP: once linked, the history import (history-import.ts accept) takes over the provisioning channel and a
   * one-decision holder of the link-session key, bound to the linked account/device and this session's link code. Without
   * this port (or when the link fails) the key is discarded and the channel closed exactly as before.
   */
  history?: (handoff: HistoryHandoff) => void;
}
/**
 * What the link flow hands the history import: the phone relays its decision envelope on the SAME provisioning address,
 * sealed to the SAME link-session key (msgr-ios docs/history-transfer.md). The key can open one decision envelope under
 * HKDF info `msgr-history-transfer` and never a provisioning envelope; the history import owns discard() and close().
 */
export type HistoryHandoff = Readonly<{ key: HistoryDecisionKey; channel: ProvisioningChannel; aci: string; deviceId: number; linkCode: string }>;
export type LinkStatus = Readonly<{ state: LinkState; reason: LinkReason; qr: string; uri: string }>;
export interface LinkFlow {
  /** The current state; `qr` is the module matrix (rows of 0/1 joined by '/') only while waiting. */
  status(): LinkStatus;
  /** Discards the current code and shows a fresh one (also the first code). Refused once linked. */
  newCode(): Promise<LinkStatus>;
  /** Resolves when the in-flight envelope (if any) has been fully handled; for tests and the probe. */
  settled(): Promise<LinkStatus>;
  context(): LinkedDeviceContext;
  stop(): void;
}

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/**
 * A flow that cannot link (yet): `unconfigured` (no server configuration in this build), `connecting` (while the
 * encrypted store opens) or `failed`/`store-unavailable` (the store refused to open; MSGR-11.59-DESKTOP: its own reason, since
 * newCode does nothing here, unlike the live flow's `store`, a failed record commit that a new code retries). It never
 * touches the network.
 */
export function staticLinkFlow(state: 'unconfigured' | 'connecting' | 'failed', reason: LinkReason = ''): LinkFlow {
  const status = (): LinkStatus => Object.freeze({ state, reason, qr: '', uri: '' });
  return Object.freeze({ status, newCode: async () => status(), settled: async () => status(),
    context: (): LinkedDeviceContext => Object.freeze({ state: 'unlinked' }), stop: () => undefined });
}

export function createLinkFlow(ports: LinkPorts): LinkFlow {
  let state: LinkState = 'connecting', reason: LinkReason = '', uri = '', qr = '';
  let generation = 0, issuedAt = 0, key: EphemeralProvisioningKey | null = null, channel: ProvisioningChannel | null = null;
  let inFlight: Promise<void> = Promise.resolve();
  let cancelExpiry: (() => void) | null = null;
  const seen = new Set<string>();
  const status = (): LinkStatus => Object.freeze({ state, reason, qr: state === 'waiting' ? qr : '', uri: state === 'waiting' ? uri : '' });
  const context = (): LinkedDeviceContext => readLinkedDevice(ports.store, ports.native);
  const fail = (why: LinkReason) => { state = 'failed'; reason = why; };
  const retire = () => {
    cancelExpiry?.(); cancelExpiry = null;
    key?.discard(); key = null;
    channel?.close(); channel = null;
    uri = ''; qr = '';
  };
  if (context().state === 'ready-for-initial-sync') state = 'ready-for-initial-sync';

  async function receive(gen: number, ch: ProvisioningChannel, held: EphemeralProvisioningKey): Promise<void> {
    const frame = await ch.next();
    if (gen !== generation) return;
    // The server closes an unprovisioned socket after ten minutes: that code is dead, so the screen says so.
    if (frame === null) { retire(); fail('expired'); return; }
    const envelope = decodeEnvelope(frame);
    const id = envelope ? digest(envelope.ciphertext) : null;
    if (id !== null && seen.has(id)) { retire(); fail('replayed'); return; }
    if (ports.now() - issuedAt > codeLifetimeMs) { retire(); fail('expired'); return; }
    const opened = envelope ? held.open(envelope) : null;
    // MSGR-12.8-DESKTOP: a history import takes a one-decision holder of the key and the channel BEFORE the key is discarded;
    // the channel is kept out of retire() so it stays open for the phone's decision. Both are released below unless handed over.
    const historyKey = opened && ports.history ? held.history?.() ?? null : null;
    const kept = historyKey ? ch : null;
    if (kept && channel === ch) channel = null;
    // One code opens at most one PROVISIONING envelope: the key is discarded before anything else happens.
    retire();
    if (id !== null) seen.add(id);
    const plaintext = opened ? decodePlaintext(opened) : null;
    opened?.fill(0);
    let handed = false;
    try {
      if (!plaintext) { fail('invalid-envelope'); return; }
      try { handed = await link(gen, plaintext, historyKey && kept ? { key: historyKey, channel: kept } : null); } finally { plaintext.identityKeyPair.fill(0); plaintext.profileKey?.fill(0); }
    } finally { if (!handed) { historyKey?.discard(); kept?.close(); } }
  }
  /** Links; true only when a history hand-off was given to ports.history (which then owns the key and the channel). */
  async function link(gen: number, plaintext: ProvisioningPlaintext, history: { key: HistoryDecisionKey; channel: ProvisioningChannel } | null): Promise<boolean> {
    await linkOnly(gen, plaintext);
    if (gen !== generation || state !== 'ready-for-initial-sync' || !history || !ports.history) return false;
    const ctx = context();
    if (ctx.state !== 'ready-for-initial-sync') return false;
    try { ports.history(Object.freeze({ key: history.key, channel: history.channel, aci: ctx.aci, deviceId: ctx.deviceId, linkCode: plaintext.linkCode })); return true; } catch { return false; }
  }
  async function linkOnly(gen: number, plaintext: ProvisioningPlaintext): Promise<void> {
    if (!ports.native.identity(plaintext.identityKeyPair)) { fail('invalid-envelope'); return; }
    if (context().state !== 'unlinked') { fail('already-linked'); return; }
    state = 'linking'; reason = '';
    const registrationId = ports.native.registrationId(), password = ports.native.devicePassword();
    const deviceName = ports.deviceName ?? defaultDeviceName;
    let response: { status: number; body: Uint8Array };
    try { response = await ports.putLink(encodeLinkRequest(plaintext.linkCode, registrationId, { name: deviceName, password })); } catch {
      fail('network'); return;
    }
    if (gen !== generation) return;
    if (response.status !== 200) {
      const code = decodeErrorCode(response.body);
      fail(response.status === 409 && code === 'DEVICE_LIMIT' ? 'device-limit'
        : response.status === 410 && code === 'LINK_CODE_USED' ? 'replayed'
          : response.status === 410 || response.status === 404 ? 'expired' : 'server');
      return;
    }
    // The server's answer is validated BEFORE anything is written: an off-schema answer or another account never links.
    const linked = decodeLinkResponse(response.body);
    if (!linked) { fail('server'); return; }
    if (linked.aci !== plaintext.aci) { fail('account-mismatch'); return; }
    try {
      await ports.store.put(linkedDeviceNamespace, linkedDeviceRecordId, linkedDeviceRecord({ aci: linked.aci, deviceId: linked.deviceId,
        registrationId, identityKeyPair: plaintext.identityKeyPair, profileKey: plaintext.profileKey, deviceName, devicePassword: password }));
    } catch { fail('store'); return; }
    const ready = context().state === 'ready-for-initial-sync';
    state = ready ? 'ready-for-initial-sync' : 'failed'; reason = ready ? '' : 'store';
    if (ready) { try { ports.onLinked?.(); } catch { /* the link itself stands */ } }
  }

  return Object.freeze({
    status,
    context,
    settled: async () => { await inFlight; return status(); },
    stop: () => { generation++; retire(); },
    async newCode(): Promise<LinkStatus> {
      if (state === 'ready-for-initial-sync' || state === 'linking') return status();
      const gen = ++generation;
      retire();
      state = 'connecting'; reason = '';
      const fresh = ports.native.ephemeral();
      let opened: ProvisioningChannel;
      try { opened = await ports.openChannel(); } catch {
        fresh.discard();
        if (gen === generation) fail('network');
        return status();
      }
      if (gen !== generation) { fresh.discard(); opened.close(); return status(); }
      key = fresh; channel = opened; issuedAt = ports.now();
      uri = linkUri(opened.address, fresh.publicKey); qr = qrRows(encodeQr(uri));
      state = 'waiting';
      // MSGR-11.59-DESKTOP: the code expires locally after codeLifetimeMs; retire() (stop, a newer code, any outcome) cancels
      // it, and a stale fire for an older generation or a code no longer waiting changes nothing.
      cancelExpiry = ports.timer(codeLifetimeMs, () => { if (gen === generation && state === 'waiting') { retire(); fail('expired'); } });
      inFlight = receive(gen, opened, fresh).catch(() => { if (gen === generation) { retire(); fail('server'); } });
      return status();
    },
  });
}
