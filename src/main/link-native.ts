import { createDecipheriv, randomBytes, randomInt } from 'node:crypto';
import { hkdf, IdentityKeyPair, PrivateKey, PublicKey } from '@signalapp/libsignal-client';
import { nonceLength, publicKeyLength, registrationIdRange, tagLength, type ProvisioningEnvelope } from './link-codec.js';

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
});
