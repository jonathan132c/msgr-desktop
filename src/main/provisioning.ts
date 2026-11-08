import { createHash } from 'node:crypto';
import { decodeEnvelope, decodeErrorCode, decodeLinkResponse, decodePlaintext, encodeLinkRequest, linkUri,
  type ProvisioningPlaintext } from './link-codec.js';
import { linkedDeviceNamespace, linkedDeviceRecord, linkedDeviceRecordId, readLinkedDevice, type LinkedDeviceContext,
  type LinkedDeviceStore } from './identity-adapter.js';
import type { EphemeralProvisioningKey, LinkNative } from './link-native.js';
import { encodeQr, qrRows } from './qr.js';

/**
 * The desktop link flow (MSGR-12.6-DESKTOP): the new-device side of phone-QR provisioning, ending at authenticated,
 * encrypted provisioning and `ready-for-initial-sync`. It publishes no prekeys, applies no initial state and sends
 * nothing (MSGR-12.5/12.7/12.12-DESKTOP own those). Steps:
 *   1. newCode(): a fresh native ephemeral key, a fresh provisioning address from the server socket, and the QR
 *      msgr://link?address=…&key=…; the previous code's key is discarded and its socket closed, so it can never open
 *      an envelope again ("Show a new code" invalidates the old code). The desktop's own timer (ports.timer) expires an
 *      unanswered code after codeLifetimeMs, independently of the server closing its socket.
 *   2. The relayed envelope is opened natively and validated (v/aci/identityKeyPair/linkCode/optional profileKey).
 *      Tampered, expired (older than codeLifetimeMs on the injected clock) or replayed envelopes cannot link.
 *   3. registrationId and the device password are generated natively; PUT /v1/devices/link spends the one-time link code.
 *   4. The returned {aci, deviceId} is validated (same account as the envelope) BEFORE anything is written; then one
 *      atomic encrypted-store put commits the linked identity + device auth, and the state is ready-for-initial-sync.
 * The user types nothing: no secret or credential ever comes from the renderer. Nothing here logs, and status()
 * carries only a state, a reason code and the QR matrix, never key material or the link code.
 */
export const linkStates = Object.freeze(['unconfigured', 'connecting', 'waiting', 'linking', 'ready-for-initial-sync', 'failed'] as const);
export type LinkState = (typeof linkStates)[number];
export const linkReasons = Object.freeze(['', 'device-limit', 'expired', 'replayed', 'invalid-envelope', 'account-mismatch',
  'network', 'server', 'store', 'store-write', 'already-linked'] as const);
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
   * Schedules `fn` after `ms` and returns its cancel. REQUIRED: the desktop's own expiry of an unanswered code
   * (codeLifetimeMs after it was shown), so the screen and its poll never wait on the server closing the socket.
   */
  timer(fn: () => void, ms: number): () => void;
  deviceName?: string;
  /** Called once the flow reaches ready-for-initial-sync by linking (MSGR-12.9-DESKTOP starts its revocation watcher). */
  onLinked?: () => void;
}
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
 * encrypted store opens) or `failed`/`store` (the store refused to open). It never touches the network.
 */
export function staticLinkFlow(state: 'unconfigured' | 'connecting' | 'failed', reason: LinkReason = ''): LinkFlow {
  const status = (): LinkStatus => Object.freeze({ state, reason, qr: '', uri: '' });
  return Object.freeze({ status, newCode: async () => status(), settled: async () => status(),
    context: (): LinkedDeviceContext => Object.freeze({ state: 'unlinked' }), stop: () => undefined });
}

export function createLinkFlow(ports: LinkPorts): LinkFlow {
  let state: LinkState = 'connecting', reason: LinkReason = '', uri = '', qr = '';
  let generation = 0, issuedAt = 0, key: EphemeralProvisioningKey | null = null, channel: ProvisioningChannel | null = null;
  let inFlight: Promise<void> = Promise.resolve(), cancelExpiry: (() => void) | null = null;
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
    // A pending frame must not replace the desktop timer's terminal expiry after its key was retired.
    if (gen !== generation || state !== 'waiting') return;
    // The server closes an unprovisioned socket after ten minutes: that code is dead, so the screen says so.
    if (frame === null) { retire(); fail('expired'); return; }
    const envelope = decodeEnvelope(frame);
    const id = envelope ? digest(envelope.ciphertext) : null;
    if (id !== null && seen.has(id)) { retire(); fail('replayed'); return; }
    if (ports.now() - issuedAt > codeLifetimeMs) { retire(); fail('expired'); return; }
    const opened = envelope ? held.open(envelope) : null;
    // One code opens at most one envelope: the key is discarded before anything else happens.
    retire();
    if (id !== null) seen.add(id);
    const plaintext = opened ? decodePlaintext(opened) : null;
    opened?.fill(0);
    if (!plaintext) { fail('invalid-envelope'); return; }
    try { await link(gen, plaintext); } finally { plaintext.identityKeyPair.fill(0); plaintext.profileKey?.fill(0); }
  }
  async function link(gen: number, plaintext: ProvisioningPlaintext): Promise<void> {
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
    } catch { fail('store-write'); return; }
    const ready = context().state === 'ready-for-initial-sync';
    // Unlike a store that could not open (static failed/store), this flow can still generate a fresh code.
    state = ready ? 'ready-for-initial-sync' : 'failed'; reason = ready ? '' : 'store-write';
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
      // The desktop expires its own code: an unanswered code dies at codeLifetimeMs even if the server never closes the
      // socket. retire() (a relayed frame, stop() or a fresh code) cancels it, and a stale firing changes nothing.
      cancelExpiry = ports.timer(() => { if (gen === generation && state === 'waiting') { retire(); fail('expired'); } }, codeLifetimeMs);
      inFlight = receive(gen, opened, fresh).catch(() => { if (gen === generation) { retire(); fail('server'); } });
      return status();
    },
  });
}
