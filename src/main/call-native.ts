import { Direction, IdentityChange, IdentityKeyPair, IdentityKeyStore, KEMPublicKey, KyberPreKeyRecord, KyberPreKeyStore, PreKeyBundle,
  PreKeyRecord, PreKeySignalMessage, PreKeyStore, PrivateKey, ProtocolAddress, PublicKey, SessionRecord, SessionStore, SignalMessage,
  SignedPreKeyRecord, SignedPreKeyStore, processPreKeyBundle, signalDecrypt, signalDecryptPreKey, signalEncrypt } from '@signalapp/libsignal-client';
import type { PeerBundles } from './call-codec.js';
import type { LinkedDeviceContext } from './identity-adapter.js';
import { prekeyStateId } from './prekeys.js';

/**
 * The call signaling session (MSGR-15.9-DESKTOP), main process only: the minimal libsignal 1:1 session layer call
 * signaling needs, over the pinned @signalapp/libsignal-client (loaded only here and in link-native.ts). The SDP, its
 * DTLS fingerprint and every ICE candidate leave this computer only inside a libsignal ciphertext, exactly as msgr-android
 * MessageSender seals a Content.Call (MSGR-8.2-ANDROID): per peer device, SessionCipher over the padded content document,
 * a PreKeySignalMessage until the peer answered, a SignalMessage after; the receiver tells them apart by parsing.
 *   - outbound sessions are built from the peer's server bundle (PQXDH: signed prekey, one-time prekey when served, Kyber);
 *   - inbound PreKeySignalMessages are opened with this device's own prekeys, read (never written) from the
 *     MSGR-12.5-DESKTOP protocol/prekey-state record; a consumed one-time EC or Kyber prekey is remembered so it can never
 *     open a second session;
 *   - the peer identity is trust-on-first-use per address (safety-number verification is another ticket);
 *   - session, identity, device-index and consumed-prekey records live ONLY in the encrypted device store (`session`
 *     namespace, ids `call/...`, versioned formats msgr-call-*\/1). With the store closed (a wipe in progress) every
 *     operation refuses: there is no in-memory or plaintext fallback.
 * Every operation is serialized (libsignal ratchet state must not interleave). Nothing is logged; failures are null/[].
 */
export const callSessionFormat = 'msgr-call-session/1';
export const callIdentityFormat = 'msgr-call-identity/1';
export const callDevicesFormat = 'msgr-call-devices/1';
export const callConsumedFormat = 'msgr-call-consumed/1';
export interface CallStore {
  get(namespace: 'protocol' | 'session', id: string): unknown;
  put(namespace: 'session', id: string, value: unknown): Promise<void>;
}
export type SealedItem = Readonly<{ destinationDeviceId: number; destinationRegistrationId: number; content: string }>;
export interface CallCipher {
  /** The peer devices this computer holds a usable session with. */
  devices(peerAci: string): Promise<number[]>;
  /** Builds a session with every served bundle device (the bundle identity must match a known one); how many were built. */
  addBundles(peerAci: string, bundles: PeerBundles): Promise<number>;
  /** Seals `plaintext` once per sessioned peer device; [] when none (or the store is closed). */
  seal(peerAci: string, plaintext: Uint8Array): Promise<SealedItem[]>;
  /** Opens one `call` envelope's content (PreKeySignalMessage or SignalMessage); null on any failure. */
  open(sourceAci: string, sourceDeviceId: number, content: string): Promise<Uint8Array | null>;
  /** Drops the sessions with `deviceIds` (409 extra / 410 stale). */
  forget(peerAci: string, deviceIds: readonly number[]): Promise<void>;
}

const u8 = (value: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(value);
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const fromB64 = (v: unknown): Uint8Array<ArrayBuffer> | null => (typeof v === 'string' && v.length > 0 ? u8(Buffer.from(v, 'base64')) : null);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const idOf = (a: ProtocolAddress) => `${a.name()}.${a.deviceId()}`;
const ids = (v: unknown): number[] => (Array.isArray(v) && v.every((n) => Number.isInteger(n) && n >= 1) ? [...v as number[]] : []);
type KeyRef = { id: number; record: string };
const keyRefs = (v: unknown): KeyRef[] => (Array.isArray(v) ? v.filter((k): k is KeyRef => isObject(k) && Number.isInteger(k.id) && typeof k.record === 'string') : []);

export function callCipher(store: () => CallStore | null, context: () => LinkedDeviceContext): CallCipher {
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = chain.then(work, work); chain = next.catch(() => undefined); return next; };
  const open = (): CallStore => { const s = store(); if (!s) throw new Error('call store closed'); return s; };
  const linked = () => { const c = context(); if (c.state !== 'ready-for-initial-sync') throw new Error('not linked'); return c; };
  const read = (ns: 'protocol' | 'session', id: string): unknown => open().get(ns, id);
  const devicesOf = (aci: string): number[] => { const r = read('session', `call/devices/${aci}`); return isObject(r) && r.format === callDevicesFormat ? ids(r.devices) : []; };
  const setDevices = (aci: string, list: number[]) => open().put('session', `call/devices/${aci}`, { format: callDevicesFormat, devices: [...new Set(list)].sort((a, b) => a - b) });
  const consumed = () => { const r = read('session', 'call/consumed'); return isObject(r) && r.format === callConsumedFormat ? { oneTime: ids(r.oneTime), pq: ids(r.pq) } : { oneTime: [], pq: [] }; };
  const prekeyState = (): Record<string, unknown> => { const r = read('protocol', prekeyStateId); if (!isObject(r)) throw new Error('no prekeys'); return r; };
  const rotating = (pair: unknown): KeyRef[] => (isObject(pair) ? keyRefs([pair.current, pair.previous]) : []);
  const find = (refs: KeyRef[], id: number): Uint8Array<ArrayBuffer> => { const k = refs.find((r) => r.id === id); const bytes = k ? fromB64(k.record) : null; if (!bytes) throw new Error('no such prekey'); return bytes; };

  class Sessions extends SessionStore {
    async saveSession(name: ProtocolAddress, record: SessionRecord): Promise<void> {
      await open().put('session', `call/session/${idOf(name)}`, { format: callSessionFormat, record: b64(record.serialize()) });
      const known = devicesOf(name.name());
      if (!known.includes(name.deviceId())) await setDevices(name.name(), [...known, name.deviceId()]);
    }
    async getSession(name: ProtocolAddress): Promise<SessionRecord | null> {
      const r = read('session', `call/session/${idOf(name)}`);
      const bytes = isObject(r) && r.format === callSessionFormat ? fromB64(r.record) : null;
      return bytes ? SessionRecord.deserialize(bytes) : null;
    }
    async getExistingSessions(addresses: ProtocolAddress[]): Promise<SessionRecord[]> {
      const found = await Promise.all(addresses.map((a) => this.getSession(a)));
      if (found.some((r) => r === null)) throw new Error('missing session');
      return found as SessionRecord[];
    }
  }
  class Identities extends IdentityKeyStore {
    async getIdentityKey(): Promise<PrivateKey> { return IdentityKeyPair.deserialize(u8(linked().identityKeyPair())).privateKey; }
    async getLocalRegistrationId(): Promise<number> { return linked().registrationId; }
    async saveIdentity(name: ProtocolAddress, key: PublicKey): Promise<IdentityChange> {
      const known = await this.getIdentity(name);
      if (known && Buffer.from(known.serialize()).equals(Buffer.from(key.serialize()))) return IdentityChange.NewOrUnchanged;
      await open().put('session', `call/identity/${idOf(name)}`, { format: callIdentityFormat, key: b64(key.serialize()) });
      return known ? IdentityChange.ReplacedExisting : IdentityChange.NewOrUnchanged;
    }
    async isTrustedIdentity(name: ProtocolAddress, key: PublicKey, _direction: Direction): Promise<boolean> {
      const known = await this.getIdentity(name);
      return known === null || Buffer.from(known.serialize()).equals(Buffer.from(key.serialize()));
    }
    async getIdentity(name: ProtocolAddress): Promise<PublicKey | null> {
      const r = read('session', `call/identity/${idOf(name)}`);
      const bytes = isObject(r) && r.format === callIdentityFormat ? fromB64(r.key) : null;
      return bytes ? PublicKey.deserialize(bytes) : null;
    }
  }
  const markConsumed = async (pool: 'oneTime' | 'pq', id: number) => {
    const c = consumed();
    if (!c[pool].includes(id)) await open().put('session', 'call/consumed', { format: callConsumedFormat, ...c, [pool]: [...c[pool], id] });
  };
  class PreKeys extends PreKeyStore {
    async savePreKey(): Promise<void> { throw new Error('prekeys are written only by prekeys.ts'); }
    async getPreKey(id: number): Promise<PreKeyRecord> {
      if (consumed().oneTime.includes(id)) throw new Error('prekey consumed');
      return PreKeyRecord.deserialize(find(keyRefs(prekeyState().oneTime), id));
    }
    async removePreKey(id: number): Promise<void> { await markConsumed('oneTime', id); }
  }
  class SignedPreKeys extends SignedPreKeyStore {
    async saveSignedPreKey(): Promise<void> { throw new Error('prekeys are written only by prekeys.ts'); }
    async getSignedPreKey(id: number): Promise<SignedPreKeyRecord> { return SignedPreKeyRecord.deserialize(find(rotating(prekeyState().signed), id)); }
  }
  class KyberPreKeys extends KyberPreKeyStore {
    async saveKyberPreKey(): Promise<void> { throw new Error('prekeys are written only by prekeys.ts'); }
    async getKyberPreKey(id: number): Promise<KyberPreKeyRecord> {
      const state = prekeyState(), oneTime = keyRefs(state.pq);
      if (oneTime.some((k) => k.id === id)) {
        if (consumed().pq.includes(id)) throw new Error('prekey consumed');
        return KyberPreKeyRecord.deserialize(find(oneTime, id));
      }
      return KyberPreKeyRecord.deserialize(find(rotating(state.lastResort), id));
    }
    async markKyberPreKeyUsed(id: number): Promise<void> {
      // A one-time Kyber prekey opens one session; the last-resort key stays usable (libsignal guards its base-key reuse).
      if (keyRefs(prekeyState().pq).some((k) => k.id === id)) await markConsumed('pq', id);
    }
  }
  const sessions = new Sessions(), identities = new Identities();
  const local = () => { const c = linked(); return ProtocolAddress.new(c.aci, c.deviceId); };
  const usable = async (aci: string): Promise<number[]> => {
    const out: number[] = [];
    for (const d of devicesOf(aci)) {
      const r = await sessions.getSession(ProtocolAddress.new(aci, d));
      if (r?.hasCurrentState()) out.push(d);
    }
    return out;
  };

  return Object.freeze({
    devices: (peerAci: string) => serial(() => usable(peerAci)).catch(() => []),
    addBundles: (peerAci: string, bundles: PeerBundles) => serial(async () => {
      const ctx = linked();
      const identity = PublicKey.deserialize(u8(bundles.identityKey));
      let built = 0;
      for (const d of bundles.devices) {
        if (peerAci === ctx.aci && d.deviceId === ctx.deviceId) continue;
        const kem = KEMPublicKey.deserialize(u8(Buffer.concat([Buffer.from([0x08]), Buffer.from(d.pqPreKey.publicKey)])));
        const bundle = PreKeyBundle.new(d.registrationId, d.deviceId, d.preKey?.keyId ?? null,
          d.preKey ? PublicKey.deserialize(u8(d.preKey.publicKey)) : null, d.signedPreKey.keyId, PublicKey.deserialize(u8(d.signedPreKey.publicKey)),
          u8(d.signedPreKey.signature), identity, d.pqPreKey.keyId, kem, u8(d.pqPreKey.signature));
        try { await processPreKeyBundle(bundle, ProtocolAddress.new(peerAci, d.deviceId), local(), sessions, identities); built++; } catch { /* that device is skipped */ }
      }
      return built;
    }).catch(() => 0),
    seal: (peerAci: string, plaintext: Uint8Array) => serial(async () => {
      const out: SealedItem[] = [];
      for (const d of await usable(peerAci)) {
        const address = ProtocolAddress.new(peerAci, d);
        const message = await signalEncrypt(u8(plaintext), address, local(), sessions, identities);
        const record = await sessions.getSession(address);
        out.push(Object.freeze({ destinationDeviceId: d, destinationRegistrationId: record?.remoteRegistrationId() ?? 0, content: b64(message.serialize()) }));
      }
      return out;
    }).catch(() => []),
    open: (sourceAci: string, sourceDeviceId: number, content: string) => serial(async () => {
      const bytes = fromB64(content);
      if (!bytes) return null;
      const address = ProtocolAddress.new(sourceAci, sourceDeviceId);
      let preKey: PreKeySignalMessage | null = null;
      try { preKey = PreKeySignalMessage.deserialize(bytes); } catch { preKey = null; }
      const plain = preKey
        ? await signalDecryptPreKey(preKey, address, local(), sessions, identities, new PreKeys(), new SignedPreKeys(), new KyberPreKeys())
        : await signalDecrypt(SignalMessage.deserialize(bytes), address, local(), sessions, identities);
      return new Uint8Array(plain);
    }).catch(() => null),
    forget: (peerAci: string, deviceIds: readonly number[]) => serial(async () => {
      await setDevices(peerAci, devicesOf(peerAci).filter((d) => !deviceIds.includes(d)));
    }).catch(() => undefined),
  });
}
