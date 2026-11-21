import { createDecipheriv, randomBytes, randomInt } from 'node:crypto';
import { CiphertextMessageType, Direction, Fingerprint, groupDecrypt, groupEncrypt, hkdf, IdentityChange, IdentityKeyPair, IdentityKeyStore, KEMKeyPair, KEMPublicKey,
  KyberPreKeyRecord, KyberPreKeyStore, PreKeyBundle, PreKeyRecord, PreKeySignalMessage, PreKeyStore, PrivateKey, processPreKeyBundle,
  processSenderKeyDistributionMessage, ProtocolAddress, PublicKey, SenderKeyDistributionMessage, SenderKeyMessage, SenderKeyRecord, SenderKeyStore, SessionRecord,
  SessionStore, signalDecrypt, signalDecryptPreKey, signalEncrypt, SignalMessage, SignedPreKeyRecord, SignedPreKeyStore }
  from '@signalapp/libsignal-client';
import { historyTransferInfo } from './history-codec.js';
import { nonceLength, publicKeyLength, registrationIdRange, tagLength, type ProvisioningEnvelope } from './link-codec.js';
import { consumeOneTimePrekey, prekeyStateId, readUsedPrekeys, usedPrekeysFormat, usedPrekeysRecordId,
  type GeneratedPrekey, type PrekeyGenerator, type PrekeyKind } from './prekeys.js';
import { strictBase64, type WireBundle } from './sync-codec.js';

/**
 * The native provisioning/identity adapter (MSGR-12.6-DESKTOP), main process only, behind the MSGR-12.1-DESKTOP native
 * seam. Every key operation goes through the pinned libsignal native module (@signalapp/libsignal-client, the same
 * 0.105.0 the iOS producer links): ephemeral Curve25519 generation, X25519 agreement, HKDF-SHA256 and IdentityKeyPair
 * validation. The AES-256-GCM open of the envelope uses the platform AEAD (node:crypto), mirroring the iOS producer's
 * CryptoKit seal; nothing here is a hand-rolled primitive. Construction (docs/provisioning.md in msgr-ios):
 *   agreement = X25519(new-device private key, phone ephemeral public key)
 *   key       = HKDF-SHA256(agreement, salt: empty, info: "msgr-provisioning", 32 bytes)
 *   plaintext = AES-256-GCM-open(key, nonce, ciphertext || 16-byte tag, no associated data)
 * No key material is ever returned to the renderer, logged, or carried in an error; failures are null.
 * MSGR-12.5-DESKTOP adds prekey generation and verification here too (prekeyNative / verifyPrekey), so this file stays
 * the only module that loads libsignal. MSGR-12.7-DESKTOP adds the own-device Signal session layer (ownDeviceSessions)
 * the initial sync rides: libsignal's own X3DH/PQXDH + Double Ratchet, never a hand-rolled primitive. MSGR-14.1-DESKTOP adds the
 * peer layer (peerSessions: 1:1 sessions with other accounts and their group sender keys) on the same terms.
 */
export const provisioningInfo = 'msgr-provisioning';
const bytes = (value: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(value);

/**
 * MSGR-15.2-DESKTOP: the safety number of this account and one peer, exactly as msgr-ios docs/safety-numbers.md (MSGR-2.7-IOS)
 * computes it: libsignal's Fingerprint with 5200 iterations, version 2, each side's stable identifier the 16 raw big-endian
 * bytes of its ACI UUID (never the text, never a number) and each side's identity public key. `displayable` is the 60-digit
 * number (the same on both sides), `scannable` the version-2 scannable fingerprint as standard base64 WITH padding (the QR
 * payload the phone's scanner compares). Null on any doubt (a malformed aci or key). Nothing here logs.
 */
export const safetyIterations = 5200, safetyVersion = 2;
export type SafetyFingerprint = Readonly<{ displayable: string; scannable: string }>;
const aciBytes = (aci: string): Uint8Array<ArrayBuffer> | null => (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(aci)
  ? bytes(Buffer.from(aci.replace(/-/g, ''), 'hex')) : null);
export function safetyFingerprint(local: { aci: string; identityKey: Uint8Array }, remote: { aci: string; identityKey: Uint8Array }): SafetyFingerprint | null {
  const localId = aciBytes(local.aci), remoteId = aciBytes(remote.aci);
  if (!localId || !remoteId) return null;
  try {
    const f = Fingerprint.new(safetyIterations, safetyVersion, localId, PublicKey.deserialize(bytes(local.identityKey)), remoteId,
      PublicKey.deserialize(bytes(remote.identityKey)));
    const displayable = f.displayableFingerprint().toString();
    return /^\d{60}$/.test(displayable) ? Object.freeze({ displayable, scannable: Buffer.from(f.scannableFingerprint().toBuffer()).toString('base64') }) : null;
  } catch { return null; }
}

/** Opens one relayed envelope with the new device's private key; null when anything does not verify. */
export function openEnvelope(privateKey: PrivateKey, envelope: ProvisioningEnvelope): Buffer | null {
  return openSealed(privateKey, envelope, provisioningInfo);
}
/**
 * MSGR-12.8-DESKTOP: opens the phone's history DECISION envelope (msgr-ios docs/history-transfer.md, MSGR-7.6-IOS), relayed
 * on the same provisioning address and sealed to the same link-session key, but under its own HKDF info
 * `msgr-history-transfer` (history-codec.ts historyTransferInfo): the same X25519 + HKDF-SHA256 + AES-256-GCM construction,
 * so a provisioning envelope never opens as a decision and a decision never opens as a provisioning envelope.
 */
export function openHistoryEnvelope(privateKey: PrivateKey, envelope: ProvisioningEnvelope): Buffer | null {
  return openSealed(privateKey, envelope, historyTransferInfo);
}
function openSealed(privateKey: PrivateKey, envelope: ProvisioningEnvelope, info: string): Buffer | null {
  let key: Buffer | null = null;
  try {
    const theirs = PublicKey.deserialize(bytes(envelope.ephemeralPublicKey));
    key = Buffer.from(hkdf(32, privateKey.agree(theirs), bytes(Buffer.from(info, 'utf8')), new Uint8Array(0)));
    if (envelope.nonce.length !== nonceLength || envelope.ciphertext.length <= tagLength) return null;
    const body = envelope.ciphertext.subarray(0, envelope.ciphertext.length - tagLength);
    const decipher = createDecipheriv('aes-256-gcm', key, envelope.nonce);
    decipher.setAuthTag(envelope.ciphertext.subarray(envelope.ciphertext.length - tagLength));
    return Buffer.concat([decipher.update(body), decipher.final()]);
  } catch {
    return null;
  } finally { key?.fill(0); }
}

/** One QR code's ephemeral provisioning key. discard() drops the private key, so the code can never open anything again. */
export interface EphemeralProvisioningKey {
  readonly publicKey: Buffer;
  open(envelope: ProvisioningEnvelope): Buffer | null;
  discard(): void;
  readonly discarded: boolean;
  /**
   * MSGR-12.8-DESKTOP: a separate holder of the same link-session key that can open AT MOST ONE history decision envelope
   * (never a provisioning envelope), or null once this key is discarded. Taken by the link flow before it discards this key.
   */
  history?(): HistoryDecisionKey | null;
}
/** The link-session key as the history import holds it: open() works once (the first call spends it), then it is gone. */
export interface HistoryDecisionKey {
  open(envelope: ProvisioningEnvelope): Buffer | null;
  discard(): void;
  readonly discarded: boolean;
}
/** Wraps a libsignal private key as a one-envelope history decision key. Exported for the test build's fixture vector only. */
export function historyKeyFrom(privateKey: PrivateKey): HistoryDecisionKey {
  let held: PrivateKey | null = privateKey;
  return Object.freeze({
    open: (envelope: ProvisioningEnvelope) => { const k = held; held = null; return k === null ? null : openHistoryEnvelope(k, envelope); },
    discard: () => { held = null; },
    get discarded() { return held === null; },
  });
}
/** A validated identity key pair: libsignal deserializes it AND its private key derives its public key. */
export interface ValidIdentity { readonly publicKey: Buffer }
export interface LinkNative {
  /** A fresh, real ephemeral key pair from the native CSPRNG (never a constant, never injected in production). */
  ephemeral(): EphemeralProvisioningKey;
  identity(serialized: Uint8Array): ValidIdentity | null;
  /** The device's libsignal registration id, generated here (never taken from the phone envelope). */
  registrationId(): number;
  /** The device password this desktop sets on PUT /v1/devices/link, generated here (never from the envelope). */
  devicePassword(): string;
  /** MSGR-12.5-DESKTOP: the prekey generator/verifier signing with this linked identity; null when the pair is invalid. */
  prekeys(identityKeyPair: Uint8Array): PrekeyGenerator | null;
}

/**
 * Natively re-derives one generated prekey (MSGR-12.5-DESKTOP): its libsignal record must deserialize as the expected
 * kind, carry the requested id, hold a private key that derives (EC) or a key pair that contains (Kyber) the claimed
 * serialized public key, and, for signed kinds, carry exactly the claimed signature, which must verify as the identity
 * key's XEdDSA signature over the SERIALIZED public key. Any doubt is false; nothing is thrown or logged.
 */
export function verifyPrekey(identityKey: Uint8Array, kind: PrekeyKind, key: GeneratedPrekey): boolean {
  try {
    const claimed = Buffer.from(key.publicKey), record = bytes(key.record);
    const signedBy = (signature: Uint8Array) => key.signature !== undefined && Buffer.from(signature).equals(Buffer.from(key.signature))
      && PublicKey.deserialize(bytes(identityKey)).verify(bytes(claimed), bytes(key.signature));
    if (kind === 'oneTime') {
      const r = PreKeyRecord.deserialize(record);
      return key.signature === undefined && r.id() === key.id && claimed.equals(Buffer.from(r.publicKey().serialize()))
        && claimed.equals(Buffer.from(r.privateKey().getPublicKey().serialize()));
    }
    if (kind === 'signed') {
      const r = SignedPreKeyRecord.deserialize(record);
      return r.id() === key.id && claimed.equals(Buffer.from(r.publicKey().serialize()))
        && claimed.equals(Buffer.from(r.privateKey().getPublicKey().serialize())) && signedBy(r.signature());
    }
    const r = KyberPreKeyRecord.deserialize(record);
    return r.id() === key.id && claimed.equals(Buffer.from(r.publicKey().serialize()))
      && claimed.equals(Buffer.from(r.keyPair().getPublicKey().serialize())) && signedBy(r.signature());
  } catch { return false; }
}

/**
 * The libsignal prekey generator for one linked identity (MSGR-12.5-DESKTOP; identity from msgr-linked-device-context-v1).
 * Every key pair comes from the native CSPRNG: Curve25519 via PrivateKey.generate(), Kyber-1024 via KEMKeyPair.generate().
 * Signed and Kyber prekeys are signed by the identity private key over their serialized public key, and each private
 * half is returned only inside its serialized libsignal record (PreKeyRecord / SignedPreKeyRecord / KyberPreKeyRecord),
 * the form a later session store loads. The identity pair stays inside this closure as a native handle.
 */
export function prekeyNative(identityKeyPair: Uint8Array): PrekeyGenerator | null {
  let pair: IdentityKeyPair;
  try { pair = IdentityKeyPair.deserialize(bytes(identityKeyPair)); } catch { return null; }
  const identityKey = Buffer.from(pair.publicKey.serialize());
  if (identityKey.length !== publicKeyLength || !identityKey.equals(Buffer.from(pair.privateKey.getPublicKey().serialize()))) return null;
  const sign = (serialized: Uint8Array) => new Uint8Array(pair.privateKey.sign(bytes(serialized)));
  const oneTime = (id: number): GeneratedPrekey => {
    const privateKey = PrivateKey.generate(), publicKey = privateKey.getPublicKey();
    return { id, publicKey: new Uint8Array(publicKey.serialize()), record: new Uint8Array(PreKeyRecord.new(id, publicKey, privateKey).serialize()) };
  };
  const kyber = (id: number, timestamp: number): GeneratedPrekey => {
    const keyPair = KEMKeyPair.generate(), publicKey = new Uint8Array(keyPair.getPublicKey().serialize()), signature = sign(publicKey);
    return { id, publicKey, signature, record: new Uint8Array(KyberPreKeyRecord.new(id, timestamp, keyPair, bytes(signature)).serialize()) };
  };
  return Object.freeze({
    identityKey: () => new Uint8Array(identityKey),
    generateSignedPrekey: async (id: number, timestamp: number): Promise<GeneratedPrekey> => {
      const privateKey = PrivateKey.generate(), publicKey = privateKey.getPublicKey();
      const serialized = new Uint8Array(publicKey.serialize()), signature = sign(serialized);
      return { id, publicKey: serialized, signature,
        record: new Uint8Array(SignedPreKeyRecord.new(id, timestamp, publicKey, privateKey, bytes(signature)).serialize()) };
    },
    generateOneTimePrekeys: async (ids: readonly number[]) => ids.map(oneTime),
    generatePqPrekeys: async (ids: readonly number[], timestamp: number) => ids.map((id) => kyber(id, timestamp)),
    verify: (kind: PrekeyKind, key: GeneratedPrekey) => verifyPrekey(identityKey, kind, key),
  });
}

/** Wraps a libsignal private key as a one-code ephemeral key. Exported for the test build's fixture vector only. */
export function ephemeralFrom(privateKey: PrivateKey): EphemeralProvisioningKey {
  let held: PrivateKey | null = privateKey;
  const publicKey = Buffer.from(privateKey.getPublicKey().serialize());
  if (publicKey.length !== publicKeyLength) throw new Error('ephemeral key refused');
  return Object.freeze({
    publicKey,
    open: (envelope: ProvisioningEnvelope) => (held === null ? null : openEnvelope(held, envelope)),
    discard: () => { held = null; },
    get discarded() { return held === null; },
    history: () => (held === null ? null : historyKeyFrom(held)),
  });
}

export const linkNative: LinkNative = Object.freeze({
  ephemeral: () => ephemeralFrom(PrivateKey.generate()),
  identity(serialized: Uint8Array): ValidIdentity | null {
    try {
      const pair = IdentityKeyPair.deserialize(bytes(serialized));
      const publicKey = Buffer.from(pair.publicKey.serialize());
      const derived = Buffer.from(pair.privateKey.getPublicKey().serialize());
      return publicKey.length === publicKeyLength && publicKey.equals(derived) ? Object.freeze({ publicKey }) : null;
    } catch { return null; }
  },
  registrationId: () => randomInt(registrationIdRange.min, registrationIdRange.max + 1),
  devicePassword: () => randomBytes(24).toString('base64url'),
  prekeys: prekeyNative,
});

/**
 * Own-device Signal sessions (MSGR-12.7-DESKTOP): the libsignal session layer between this computer and the account's
 * OTHER devices (the phone is device 1), the only peers the initial sync talks to. Authorization lives here, natively:
 *   - every address is the account's OWN aci; a session for any other aci is never stored or used;
 *   - an own-aci identity key is trusted ONLY when it equals this device's identity key (the phone shares the account's
 *     identity pair at link time), so a relay-made ghost device gets no session (install() refuses its bundle before
 *     any processing) and a message under another identity is refused by libsignal's own trust check (open() reports
 *     `identity`, distinct from a `decrypt` failure of tampered ciphertext);
 *   - sessions live only as libsignal SessionRecord bytes in the encrypted store, each own device's ONE sealed record
 *     {format: msgr-own-session/1, value} in the per-record `inbox` namespace (inbox/own-session/<deviceId>,
 *     MSGR-11.123-DESKTOP): a session save (every signalEncrypt / signalDecrypt) re-seals only that small record, never
 *     the `protocol` namespace (linked identity, ~100 EC + ~100 Kyber prekey records, reuse protection). Sessions an
 *     earlier build kept in the single protocol/signal-sessions map are still READ (a missing record falls back to it;
 *     a null one never does), and the save that moves a device per record removes its entry from that map once (the
 *     map a null tombstone once empty); an off-schema record fails closed and is never overwritten;
 *   - this device's prekeys live in protocol/prekey-state. EC consumption persists protocol/prekeys-used protection
 *     and deletes the private EC record and its pending upload id in ONE sealed protocol write (MSGR-11.144-DESKTOP,
 *     prekeys.ts consumeOneTimePrekey; last-resort Kyber is reusable by design): key consumption, the one protocol
 *     write a PreKeySignalMessage decrypt still makes.
 * Nothing is logged or thrown with content; every failure is a typed result.
 */
/**
 * The encrypted store as the protocol layer sees it: `protocol` (one sealed namespace) and the per-record `inbox` (peer +
 * own session state). `putMany` (device-store.ts) seals several protocol records in one write; a backing without it
 * writes them one by one, protection first.
 */
export interface ProtocolBacking { get(namespace: 'protocol' | 'inbox', id: string): unknown; put(namespace: 'protocol' | 'inbox', id: string, value: unknown): Promise<void>;
  putMany?(namespace: 'protocol', records: readonly (readonly [string, unknown])[]): Promise<void> }
export const ownSessionNamespace = 'inbox', ownSessionFormat = 'msgr-own-session/1';
export const ownSessionRecordId = (deviceId: number) => `own-session/${deviceId}`;
/** The earlier single-record layout of own-device sessions (read as a fallback; written only to remove a migrated device). */
export const signalSessionsRecordId = 'signal-sessions', signalSessionsFormat = 'msgr-signal-sessions/1';
export { usedPrekeysRecordId, usedPrekeysFormat } from './prekeys.js';
export type InstallResult = 'installed' | 'foreign-identity' | 'invalid';
export type OpenResult = Readonly<{ ok: true; plaintext: Buffer } | { ok: false; reason: 'identity' | 'decrypt' }>;
export interface OwnDeviceSessions {
  hasSession(deviceId: number): Promise<boolean>;
  /** Installs a session from the server's bundle for one own device; a bundle under another identity key is refused untouched. */
  install(bundle: WireBundle): Promise<InstallResult>;
  /** Encrypts padded plaintext for one own device: base64 CiphertextMessage bytes + the peer's registration id, or null. */
  seal(deviceId: number, padded: Uint8Array): Promise<{ content: string; registrationId: number } | null>;
  /** Decrypts one own-device envelope's content (a PreKeySignalMessage when it parses as one, else a SignalMessage). */
  open(deviceId: number, content: string): Promise<OpenResult>;
}
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/**
 * Own-device session state over `store`: one sealed record per device, a miss falling back to the earlier map (read once).
 * The migration completes per device: the save that seals a device's record then removes that device's entry from the
 * earlier map (ONE protocol write, once; the map dropped as a null tombstone when it empties), so no stale SessionRecord
 * outlives its move. A leftover entry beside an existing record (an interrupted migration) goes on the next save; an
 * off-schema map is never rewritten.
 */
function ownSessionState(store: ProtocolBacking) {
  let legacy: Record<string, unknown> | null = null;
  const legacyMap = (): Record<string, unknown> => {
    if (!legacy) {
      const old = store.get('protocol', signalSessionsRecordId);
      if (old !== undefined && old !== null && (!isRecord(old) || old.format !== signalSessionsFormat || !isRecord(old.sessions))) throw new Error('sessions unreadable');
      legacy = isRecord(old) ? old.sessions as Record<string, unknown> : {};
    }
    return legacy;
  };
  const read = (device: number): string | undefined => {
    const value = store.get(ownSessionNamespace, ownSessionRecordId(device));
    if (value === null) return undefined;
    if (value !== undefined) {
      if (!isRecord(value) || Object.keys(value).join() !== 'format,value' || value.format !== ownSessionFormat || typeof value.value !== 'string') {
        throw new Error('sessions unreadable');
      }
      return value.value;
    }
    const map = legacyMap(), found = Object.hasOwn(map, String(device)) ? map[String(device)] : undefined;
    return typeof found === 'string' ? found : undefined;
  };
  const write = async (device: number, value: string) => {
    await store.put(ownSessionNamespace, ownSessionRecordId(device), { format: ownSessionFormat, value });
    let map: Record<string, unknown>;
    try { map = legacyMap(); } catch { return; }
    if (!Object.hasOwn(map, String(device))) return;
    const rest = Object.fromEntries(Object.entries(map).filter(([key]) => key !== String(device)));
    await store.put('protocol', signalSessionsRecordId, Object.keys(rest).length === 0 ? null : { format: signalSessionsFormat, sessions: rest });
    legacy = rest;
  };
  return { read, write };
}
type StoredKey = { id: number; record: string };
/** The private libsignal records of protocol/prekey-state (prekeys.ts PrekeyState), read only. */
function prekeyRecords(backing: ProtocolBacking) {
  const state = backing.get('protocol', prekeyStateId);
  const usedIds = readUsedPrekeys(backing);
  const list = (v: unknown): StoredKey[] => (Array.isArray(v) ? v.filter((k): k is StoredKey => isRecord(k) && typeof k.id === 'number' && typeof k.record === 'string') : []);
  const pair = (v: unknown) => (isRecord(v) ? list([v.current, v.previous]) : []);
  const s = isRecord(state) ? state : {};
  return { signed: pair(s.signed), lastResort: pair(s.lastResort), oneTime: list(s.oneTime).filter((k) => !usedIds.oneTime.has(k.id)),
    pq: list(s.pq).filter((k) => !usedIds.pq.has(k.id)), used: usedIds };
}
const recordBytes = (keys: readonly StoredKey[], id: number) => {
  const found = keys.find((k) => k.id === id), raw = found ? strictBase64(found.record) : null;
  if (!raw) throw new Error('prekey unavailable');
  return bytes(raw);
};
/** Shared by own-device and peer sessions; callers serialize native use with maintenance on the initial-sync queue. */
function devicePrekeyStores(store: ProtocolBacking) {
  const markUsed = async (pool: 'oneTime' | 'pq', id: number) => {
    const { used } = prekeyRecords(store);
    used[pool].add(id);
    await store.put('protocol', usedPrekeysRecordId, { format: usedPrekeysFormat, oneTime: [...used.oneTime], pq: [...used.pq] });
  };
  const prekeyStore = new (class extends PreKeyStore {
    async savePreKey(): Promise<void> { throw new Error('prekeys are owned by prekeys.ts'); }
    async getPreKey(id: number): Promise<PreKeyRecord> { return PreKeyRecord.deserialize(recordBytes(prekeyRecords(store).oneTime, id)); }
    // MSGR-11.144-DESKTOP: reuse protection and the private record's removal in ONE sealed protocol write (prekeys.ts).
    async removePreKey(id: number): Promise<void> { await consumeOneTimePrekey(store, id); }
  })();
  const signedStore = new (class extends SignedPreKeyStore {
    async saveSignedPreKey(): Promise<void> { throw new Error('prekeys are owned by prekeys.ts'); }
    async getSignedPreKey(id: number): Promise<SignedPreKeyRecord> { return SignedPreKeyRecord.deserialize(recordBytes(prekeyRecords(store).signed, id)); }
  })();
  const kyberStore = new (class extends KyberPreKeyStore {
    async saveKyberPreKey(): Promise<void> { throw new Error('prekeys are owned by prekeys.ts'); }
    async getKyberPreKey(id: number): Promise<KyberPreKeyRecord> {
      const r = prekeyRecords(store);
      return KyberPreKeyRecord.deserialize(recordBytes([...r.pq, ...r.lastResort], id));
    }
    async markKyberPreKeyUsed(id: number): Promise<void> { if (prekeyRecords(store).pq.some((k) => k.id === id)) await markUsed('pq', id); }
  })();
  return { prekeyStore, signedStore, kyberStore };
}
/** A server bundle as a libsignal PreKeyBundle under `identityKey` (the Kyber key re-prefixed with its 0x08 type byte). */
const prekeyBundle = (bundle: WireBundle, identityKey: PublicKey) => PreKeyBundle.new(bundle.registrationId, bundle.deviceId,
  bundle.preKey?.keyId ?? null, bundle.preKey ? PublicKey.deserialize(bytes(bundle.preKey.publicKey)) : null, bundle.signedPreKey.keyId,
  PublicKey.deserialize(bytes(bundle.signedPreKey.publicKey)), bytes(bundle.signedPreKey.signature), identityKey, bundle.pqPreKey.keyId,
  KEMPublicKey.deserialize(bytes(Buffer.concat([Buffer.of(0x08), bundle.pqPreKey.publicKey]))), bytes(bundle.pqPreKey.signature));

export function ownDeviceSessions({ aci, deviceId, registrationId, identityKeyPair, store }: { aci: string; deviceId: number; registrationId: number;
  identityKeyPair: Uint8Array; store: ProtocolBacking }): OwnDeviceSessions | null {
  let pair: IdentityKeyPair;
  try { pair = IdentityKeyPair.deserialize(bytes(identityKeyPair)); } catch { return null; }
  const ownKey = Buffer.from(pair.publicKey.serialize());
  if (ownKey.length !== publicKeyLength || !ownKey.equals(Buffer.from(pair.privateKey.getPublicKey().serialize()))) return null;
  let local: ProtocolAddress;
  try { local = ProtocolAddress.new(aci, deviceId); } catch { return null; }
  const own =(name: ProtocolAddress) => name.name() === aci && name.deviceId() !== deviceId;
  const state = ownSessionState(store);
  const sessions = new (class extends SessionStore {
    async saveSession(name: ProtocolAddress, record: SessionRecord): Promise<void> {
      if (!own(name)) throw new Error('session refused');
      // MSGR-11.123-DESKTOP: only this device's record is sealed; an unreadable one is refused, never overwritten.
      state.read(name.deviceId());
      await state.write(name.deviceId(), Buffer.from(record.serialize()).toString('base64'));
    }
    async getSession(name: ProtocolAddress): Promise<SessionRecord | null> {
      const raw = own(name) ? strictBase64(state.read(name.deviceId())) : null;
      return raw ? SessionRecord.deserialize(bytes(raw)) : null;
    }
    async getExistingSessions(addresses: ProtocolAddress[]): Promise<SessionRecord[]> {
      const found = await Promise.all(addresses.map((a) => this.getSession(a)));
      if (found.some((r) => r === null)) throw new Error('session missing');
      return found as SessionRecord[];
    }
  })();
  let untrusted = false;
  const identity = new (class extends IdentityKeyStore {
    async getIdentityKey(): Promise<PrivateKey> { return pair.privateKey; }
    async getLocalRegistrationId(): Promise<number> { return registrationId; }
    async saveIdentity(): Promise<IdentityChange> { return IdentityChange.NewOrUnchanged; }
    async isTrustedIdentity(name: ProtocolAddress, key: PublicKey, _direction: Direction): Promise<boolean> {
      const trusted = own(name) && Buffer.from(key.serialize()).equals(ownKey);
      if (!trusted) untrusted = true;
      return trusted;
    }
    async getIdentity(name: ProtocolAddress): Promise<PublicKey | null> { return own(name) ? pair.publicKey : null; }
  })();
  const { prekeyStore, signedStore, kyberStore } = devicePrekeyStores(store);
  const address = (peer: number) => ProtocolAddress.new(aci, peer);
  return Object.freeze({
    hasSession: async (peer: number) => {
      try { return peer !== deviceId && (await sessions.getSession(address(peer)))?.hasCurrentState() === true; } catch { return false; }
    },
    async install(bundle: WireBundle): Promise<InstallResult> {
      if (!bundle.identityKey.equals(ownKey) || bundle.deviceId === deviceId) return 'foreign-identity';
      try {
        await processPreKeyBundle(prekeyBundle(bundle, pair.publicKey), address(bundle.deviceId), local, sessions, identity);
        return 'installed';
      } catch { return 'invalid'; }
    },
    async seal(peer: number, padded: Uint8Array) {
      try {
        const message = await signalEncrypt(bytes(padded), address(peer), local, sessions, identity);
        const record = await sessions.getSession(address(peer));
        return record ? { content: Buffer.from(message.serialize()).toString('base64'), registrationId: record.remoteRegistrationId() } : null;
      } catch { return null; }
    },
    async open(peer: number, content: string): Promise<OpenResult> {
      untrusted = false;
      const raw = strictBase64(content);
      if (!raw || peer === deviceId) return Object.freeze({ ok: false, reason: 'decrypt' });
      try {
        let prekeyMessage: PreKeySignalMessage | null = null;
        try { prekeyMessage = PreKeySignalMessage.deserialize(bytes(raw)); } catch { prekeyMessage = null; }
        const plaintext = prekeyMessage
          ? await signalDecryptPreKey(prekeyMessage, address(peer), local, sessions, identity, prekeyStore, signedStore, kyberStore)
          : await signalDecrypt(SignalMessage.deserialize(bytes(raw)), address(peer), local, sessions, identity);
        return Object.freeze({ ok: true, plaintext: Buffer.from(plaintext) });
      } catch { return Object.freeze({ ok: false, reason: untrusted ? 'identity' : 'decrypt' }); }
    },
  });
}

/**
 * Peer Signal sessions (MSGR-14.1-DESKTOP): this computer's libsignal sessions with OTHER accounts' devices, for 1:1 text
 * (docs/content-schema.md, MSGR-4.6-IOS) and the sender keys of their group messages (MSGR-6.3-IOS). Authorization, natively:
 *   - an address under this account's OWN aci is never a peer (own devices are ownDeviceSessions' alone): refused untouched;
 *   - a peer's identity key is pinned the first time it is seen (a GET /v1/keys/<aci>/<deviceId> bundle, or the first
 *     PreKeySignalMessage it sends) as its peer-identity record; a later bundle under another key is `foreign-identity` and
 *     never installed, and a message under another key is refused by libsignal's own trust check (`identity`, distinct from
 *     a `decrypt` failure of tampered ciphertext). Nothing here re-trusts on its own: the ONE deliberate re-pin path is
 *     MSGR-15.2-DESKTOP's explicit Accept (safety-numbers.ts), which calls repin() with the exact candidate key the user was
 *     shown, re-derived in the main process (never a renderer value, never the server's key of the moment), and drops that
 *     peer's sessions (null tombstones) so the next send installs fresh bundles under the accepted key;
 *   - sessions live only as SessionRecord bytes, sender keys only as SenderKeyRecord bytes (distribution id = the group id)
 *     and pinned identities only as public-key bytes, each ONE sealed record {format: msgr-peer-state/1, value} in the
 *     encrypted store's per-record `inbox` namespace (inbox/peer-session/<aci>.<device>, inbox/peer-identity/<aci>,
 *     inbox/peer-sender-key/<aci>.<device>.<distribution id>): a save re-seals only its own small record, never the protocol
 *     namespace (linked identity, prekeys) nor any other peer's or own device's, so its cost does not grow with the peers
 *     this computer has talked to. State an earlier build kept in the single protocol/peer-sessions, peer-identities and
 *     sender-keys maps is still READ (a missing record falls back to it) and never rewritten; this device's prekeys are
 *     read from protocol/prekey-state like the own-device layer (EC consumption persists reuse protection, then deletes
 *     the private record and its pending upload id through prekeys.ts).
 * Callers serialize every use (messages.ts runs it on the initial sync's queue). Nothing logs; failures are typed results.
 */
export const peerStateNamespace = 'inbox', peerStateFormat = 'msgr-peer-state/1';
export type PeerStateKind = 'session' | 'identity' | 'sender-key';
export const peerStateRecordId = (kind: PeerStateKind, key: string) => `peer-${kind}/${key}`;
/** The earlier single-record layout (read only, never written). */
export const peerSessionsRecordId = 'peer-sessions', peerSessionsFormat = 'msgr-peer-sessions/1';
export const peerIdentitiesRecordId = 'peer-identities', peerIdentitiesFormat = 'msgr-peer-identities/1';
export const senderKeysRecordId = 'sender-keys', senderKeysFormat = 'msgr-sender-keys/1';
const legacyPeerState: Readonly<Record<PeerStateKind, readonly [string, string, string]>> = Object.freeze({
  session: [peerSessionsRecordId, peerSessionsFormat, 'sessions'], identity: [peerIdentitiesRecordId, peerIdentitiesFormat, 'identities'],
  'sender-key': [senderKeysRecordId, senderKeysFormat, 'keys'] });
export type PeerSealed = Readonly<{ content: string; registrationId: number; type: 'prekey' | 'ciphertext' }>;
export interface PeerSessions {
  hasSession(peerAci: string, deviceId: number): Promise<boolean>;
  /** Installs a session from the server's bundle for one peer device; a bundle under another pinned key is refused untouched. */
  install(peerAci: string, bundle: WireBundle): Promise<InstallResult>;
  /** Encrypts padded plaintext for one peer device: base64 CiphertextMessage bytes, its envelope type and the registration id. */
  seal(peerAci: string, deviceId: number, padded: Uint8Array): Promise<PeerSealed | null>;
  /** Decrypts one 1:1 envelope's content (a PreKeySignalMessage when it parses as one, else a SignalMessage). */
  open(peerAci: string, deviceId: number, content: string): Promise<OpenResult>;
  /** Stores a peer device's SenderKeyDistributionMessage (base64) for `groupId`; false when it is not one for that group. */
  distribution(peerAci: string, deviceId: number, groupId: string, message: string): Promise<boolean>;
  /** Decrypts one group envelope's SenderKeyMessage content with the sender's stored sender key; refused unless its distribution id is `groupId`. */
  groupOpen(peerAci: string, deviceId: number, groupId: string, content: string): Promise<OpenResult>;
  /**
   * Group send (MSGR-14.1-DESKTOP, MSGR-6.3-IOS): THIS device's SenderKeyDistributionMessage (base64) for distribution id
   * `groupId`, creating its sender key on first use (kept only as SenderKeyRecord bytes under this device's own address in
   * inbox/peer-sender-key/...); null on any doubt.
   */
  ownDistribution(groupId: string): Promise<string | null>;
  /** One group message: `padded` groupEncrypt-ed ONCE with this device's sender key for `groupId` (base64 SenderKeyMessage), or null. */
  groupSeal(groupId: string, padded: Uint8Array): Promise<string | null>;
  /**
   * The registration id of the session this device holds with (aci, deviceId): a peer session, or for this account's own
   * aci the own-device session (inbox/own-session/<deviceId>, else the earlier protocol/signal-sessions map; never written here);
   * null when there is none.
   */
  registration(aci: string, deviceId: number): Promise<number | null>;
  /** MSGR-15.2-DESKTOP: the peer's pinned identity public key, or null (none pinned, or unreadable). */
  pinnedIdentity(peerAci: string): Buffer | null;
  /**
   * MSGR-15.2-DESKTOP, the ONE deliberate re-pin (safety-numbers.ts accept): pins exactly `identityKey` (33-byte serialized,
   * must deserialize) for the peer and drops its sessions with `devices` (null tombstones), so the next send re-installs them
   * from bundles under that key. False (nothing written) on any doubt.
   */
  repin(peerAci: string, identityKey: Uint8Array, devices: readonly number[]): Promise<boolean>;
}
type Keyed = Readonly<Record<string, string>>;
/** One map of the earlier single-record layout (read only); off-schema fails closed. */
function keyed(backing: ProtocolBacking, id: string, format: string, field: string): Keyed {
  const value = backing.get('protocol', id);
  if (value === undefined) return {};
  if (!isRecord(value) || value.format !== format || !isRecord(value[field]) || !Object.values(value[field]).every((v) => typeof v === 'string')) {
    throw new Error('peer state unreadable');
  }
  return value[field] as Keyed;
}
/** Per-record peer state over `store`: one sealed record per value, a miss falling back to the earlier maps (read once). */
function peerState(store: ProtocolBacking) {
  const legacy = new Map<PeerStateKind, Keyed>();
  const read = (kind: PeerStateKind, key: string): string | undefined => {
    const value = store.get(peerStateNamespace, peerStateRecordId(kind, key));
    // MSGR-15.2-DESKTOP: a null tombstone (a session dropped by repin) is absent, and never falls back to the earlier maps.
    if (value === null) return undefined;
    if (value !== undefined) {
      if (!isRecord(value) || Object.keys(value).join() !== 'format,value' || value.format !== peerStateFormat || typeof value.value !== 'string') {
        throw new Error('peer state unreadable');
      }
      return value.value;
    }
    let old = legacy.get(kind);
    if (!old) { const [id, format, field] = legacyPeerState[kind]; old = keyed(store, id, format, field); legacy.set(kind, old); }
    return Object.hasOwn(old, key) ? old[key] : undefined;
  };
  const write = (kind: PeerStateKind, key: string, value: string | null) =>
    store.put(peerStateNamespace, peerStateRecordId(kind, key), value === null ? null : { format: peerStateFormat, value });
  return { read, write };
}

export function peerSessions({ aci, deviceId, registrationId, identityKeyPair, store }: { aci: string; deviceId: number; registrationId: number;
  identityKeyPair: Uint8Array; store: ProtocolBacking }): PeerSessions | null {
  let pair: IdentityKeyPair;
  try { pair = IdentityKeyPair.deserialize(bytes(identityKeyPair)); } catch { return null; }
  let local: ProtocolAddress;
  try { local = ProtocolAddress.new(aci, deviceId); } catch { return null; }
  const peer = (name: ProtocolAddress) => name.name() !== aci && /^[0-9a-f-]{36}$/.test(name.name());
  const at = (name: ProtocolAddress) => `${name.name()}.${name.deviceId()}`;
  const { read, write } = peerState(store);
  const pinned = (name: string) => { const raw = strictBase64(read('identity', name)); return raw ? Buffer.from(raw) : null; };
  const sessions = new (class extends SessionStore {
    async saveSession(name: ProtocolAddress, record: SessionRecord): Promise<void> {
      if (!peer(name)) throw new Error('session refused');
      await write('session', at(name), Buffer.from(record.serialize()).toString('base64'));
    }
    async getSession(name: ProtocolAddress): Promise<SessionRecord | null> {
      const raw = peer(name) ? strictBase64(read('session', at(name))) : null;
      return raw ? SessionRecord.deserialize(bytes(raw)) : null;
    }
    async getExistingSessions(addresses: ProtocolAddress[]): Promise<SessionRecord[]> {
      const found = await Promise.all(addresses.map((a) => this.getSession(a)));
      if (found.some((r) => r === null)) throw new Error('session missing');
      return found as SessionRecord[];
    }
  })();
  let untrusted = false;
  const identity = new (class extends IdentityKeyStore {
    async getIdentityKey(): Promise<PrivateKey> { return pair.privateKey; }
    async getLocalRegistrationId(): Promise<number> { return registrationId; }
    async saveIdentity(name: ProtocolAddress, key: PublicKey): Promise<IdentityChange> {
      if (!peer(name)) throw new Error('identity refused');
      if (pinned(name.name()) === null) await write('identity', name.name(), Buffer.from(key.serialize()).toString('base64'));
      return IdentityChange.NewOrUnchanged;
    }
    async isTrustedIdentity(name: ProtocolAddress, key: PublicKey, _direction: Direction): Promise<boolean> {
      const known = peer(name) ? pinned(name.name()) : null;
      const trusted = peer(name) && (known === null || known.equals(Buffer.from(key.serialize())));
      if (!trusted) untrusted = true;
      return trusted;
    }
    async getIdentity(name: ProtocolAddress): Promise<PublicKey | null> { const k = peer(name) ? pinned(name.name()) : null; return k ? PublicKey.deserialize(bytes(k)) : null; }
  })();
  // A sender key is a peer device's, or this device's OWN (group send); never another own device's.
  const keyHolder = (sender: ProtocolAddress) => peer(sender) || (sender.name() === aci && sender.deviceId() === deviceId);
  const senderKeys = new (class extends SenderKeyStore {
    async saveSenderKey(sender: ProtocolAddress, distributionId: string, record: SenderKeyRecord): Promise<void> {
      if (!keyHolder(sender)) throw new Error('sender key refused');
      await write('sender-key', `${at(sender)}.${distributionId}`, Buffer.from(record.serialize()).toString('base64'));
    }
    async getSenderKey(sender: ProtocolAddress, distributionId: string): Promise<SenderKeyRecord | null> {
      const raw = keyHolder(sender) ? strictBase64(read('sender-key', `${at(sender)}.${distributionId}`)) : null;
      return raw ? SenderKeyRecord.deserialize(bytes(raw)) : null;
    }
  })();
  const { prekeyStore, signedStore, kyberStore } = devicePrekeyStores(store);
  const address = (name: string, device: number) => ProtocolAddress.new(name, device);
  const refused = (reason: 'identity' | 'decrypt'): OpenResult => Object.freeze({ ok: false, reason });
  return Object.freeze({
    hasSession: async (name: string, device: number) => {
      try { return (await sessions.getSession(address(name, device)))?.hasCurrentState() === true; } catch { return false; }
    },
    async install(name: string, bundle: WireBundle): Promise<InstallResult> {
      try {
        if (name === aci) return 'foreign-identity';
        const known = pinned(name);
        if (known !== null && !known.equals(bundle.identityKey)) return 'foreign-identity';
        await processPreKeyBundle(prekeyBundle(bundle, PublicKey.deserialize(bytes(bundle.identityKey))), address(name, bundle.deviceId), local, sessions, identity);
        return 'installed';
      } catch { return 'invalid'; }
    },
    async seal(name: string, device: number, padded: Uint8Array): Promise<PeerSealed | null> {
      try {
        const message = await signalEncrypt(bytes(padded), address(name, device), local, sessions, identity);
        const record = await sessions.getSession(address(name, device));
        if (!record) return null;
        return Object.freeze({ content: Buffer.from(message.serialize()).toString('base64'), registrationId: record.remoteRegistrationId(),
          type: message.type() === CiphertextMessageType.PreKey ? 'prekey' : 'ciphertext' });
      } catch { return null; }
    },
    async open(name: string, device: number, content: string): Promise<OpenResult> {
      untrusted = false;
      const raw = strictBase64(content);
      if (!raw || name === aci) return refused('decrypt');
      try {
        let prekeyMessage: PreKeySignalMessage | null = null;
        try { prekeyMessage = PreKeySignalMessage.deserialize(bytes(raw)); } catch { prekeyMessage = null; }
        const from = address(name, device);
        const plaintext = prekeyMessage
          ? await signalDecryptPreKey(prekeyMessage, from, local, sessions, identity, prekeyStore, signedStore, kyberStore)
          : await signalDecrypt(SignalMessage.deserialize(bytes(raw)), from, local, sessions, identity);
        return Object.freeze({ ok: true, plaintext: Buffer.from(plaintext) });
      } catch { return refused(untrusted ? 'identity' : 'decrypt'); }
    },
    async distribution(name: string, device: number, groupId: string, message: string): Promise<boolean> {
      const raw = strictBase64(message);
      if (!raw || name === aci) return false;
      try {
        const skdm = SenderKeyDistributionMessage.deserialize(bytes(raw));
        if (skdm.distributionId().toLowerCase() !== groupId) return false;
        await processSenderKeyDistributionMessage(address(name, device), skdm, senderKeys);
        return true;
      } catch { return false; }
    },
    async groupOpen(name: string, device: number, groupId: string, content: string): Promise<OpenResult> {
      const raw = strictBase64(content);
      if (!raw || name === aci) return refused('decrypt');
      try {
        // The sender key is chosen by the distribution id INSIDE the message: one of another group is refused untouched.
        if (SenderKeyMessage.deserialize(bytes(raw)).distributionId().toLowerCase() !== groupId) return refused('decrypt');
        return Object.freeze({ ok: true, plaintext: Buffer.from(await groupDecrypt(address(name, device), senderKeys, bytes(raw))) });
      } catch { return refused('decrypt'); }
    },
    async ownDistribution(groupId: string): Promise<string | null> {
      try { return Buffer.from((await SenderKeyDistributionMessage.create(local, groupId, senderKeys)).serialize()).toString('base64'); } catch { return null; }
    },
    async groupSeal(groupId: string, padded: Uint8Array): Promise<string | null> {
      try { return Buffer.from((await groupEncrypt(local, groupId, senderKeys, bytes(padded))).serialize()).toString('base64'); } catch { return null; }
    },
    async registration(name: string, device: number): Promise<number | null> {
      try {
        if (name === aci) {
          if (device === deviceId) return null;
          const raw = strictBase64(ownSessionState(store).read(device));
          return raw ? SessionRecord.deserialize(bytes(raw)).remoteRegistrationId() : null;
        }
        return (await sessions.getSession(address(name, device)))?.remoteRegistrationId() ?? null;
      } catch { return null; }
    },
    pinnedIdentity: (name: string) => { try { return name !== aci && /^[0-9a-f-]{36}$/.test(name) ? pinned(name) : null; } catch { return null; } },
    async repin(name: string, identityKey: Uint8Array, devices: readonly number[]): Promise<boolean> {
      if (name === aci || !/^[0-9a-f-]{36}$/.test(name) || !devices.every((d) => Number.isInteger(d) && d >= 1)) return false;
      try { PublicKey.deserialize(bytes(identityKey)); } catch { return false; }
      await write('identity', name, Buffer.from(identityKey).toString('base64'));
      for (const d of devices) await write('session', `${name}.${d}`, null);
      return true;
    },
  });
}
