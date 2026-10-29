import { createDecipheriv, randomBytes, randomInt } from 'node:crypto';
import { hkdf, IdentityKeyPair, KEMKeyPair, KyberPreKeyRecord, PreKeyRecord, PrivateKey, PublicKey, SignedPreKeyRecord }
  from '@signalapp/libsignal-client';
import { nonceLength, publicKeyLength, registrationIdRange, tagLength, type ProvisioningEnvelope } from './link-codec.js';
import type { GeneratedPrekey, PrekeyGenerator, PrekeyKind } from './prekeys.js';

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
 * the only module that loads libsignal.
 */
export const provisioningInfo = 'msgr-provisioning';
const bytes = (value: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(value);

/** Opens one relayed envelope with the new device's private key; null when anything does not verify. */
export function openEnvelope(privateKey: PrivateKey, envelope: ProvisioningEnvelope): Buffer | null {
  let key: Buffer | null = null;
  try {
    const theirs = PublicKey.deserialize(bytes(envelope.ephemeralPublicKey));
    key = Buffer.from(hkdf(32, privateKey.agree(theirs), bytes(Buffer.from(provisioningInfo, 'utf8')), new Uint8Array(0)));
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
