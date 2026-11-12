// TEST BUILD ONLY (MSGR-12.7-DESKTOP): the phone end of the own-device Signal session, played with the REAL pinned
// @signalapp/libsignal-client (the same 0.105.0 the MSGR-7.4-IOS producer links) and in-memory stores. It holds the
// account's identity pair (the one the phone shared at link time, so it is the desktop's own), publishes a bundle in
// msgr-server's GET /v1/keys/:aci/:deviceId wire shape (Kyber key raw, MSGR-1.10-SERVER), decrypts the desktop's
// request, and answers with snapshotChunk documents whose payload is the RETAINED producer vector
// (fixtures/sync/ios-vector.json, MSGR-7.4-IOS Tests/Fixtures/linked-initial-state-vector.json verbatim): the vector's
// own chunk document bytes unchanged, or the vector's canonical snapshot bytes cut into smaller chunks for the
// ordering/retry cases. Chunk documents and padding are written here independently of the production codec (sorted
// keys by hand, zero padding to the next multiple of 160), so the production decoder is checked against the producer's
// rules, not against itself. NOTE: the vector carries no phone-made ciphertext, so envelopes are encrypted at test time
// by real libsignal on both ends; no retained phone-encrypted envelope is claimed.
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Direction, IdentityChange, IdentityKeyPair, IdentityKeyStore, KEMKeyPair, KEMPublicKey, KyberPreKeyRecord, KyberPreKeyStore, PreKeyBundle,
  PreKeyRecord, PreKeySignalMessage, PreKeyStore, PrivateKey, processPreKeyBundle, ProtocolAddress, PublicKey, SessionRecord, SessionStore,
  signalDecrypt, signalDecryptPreKey, signalEncrypt, SignalMessage, SignedPreKeyRecord, SignedPreKeyStore } from '@signalapp/libsignal-client';

export const vectorText = await readFile(new URL('./ios-vector.json', import.meta.url), 'utf8');
export const vector = JSON.parse(vectorText);
export const provenance = JSON.parse(await readFile(new URL('./provenance.json', import.meta.url), 'utf8'));
export const vectorSha256 = createHash('sha256').update(vectorText).digest('hex');
/** Plaintext markers of the vector that must never reach the relay or a file in the clear. */
export const plaintextMarkers = Object.freeze(['Alice Liddell', 'cara.07', 'aGFzaC1hbGljZS0x', 'oaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaE=',
  'Book club', 'phone.42', 'Tuesdays', 'a2tra2tra2tra2tra2tra2tra2tra2tra2tra2tra2s=']);

const u8 = (b) => new Uint8Array(b);
/** Zero padding to the NEXT multiple of 160 (msgr-ios docs/content-schema.md), written independently. */
export const pad160 = (bytes) => { const out = Buffer.alloc((Math.floor(bytes.length / 160) + 1) * 160); Buffer.from(bytes).copy(out); return out; };
const unpad = (bytes) => { let end = bytes.length; while (end > 0 && bytes[end - 1] === 0) end--; return Buffer.from(bytes.subarray(0, end)); };
/** One snapshotChunk document, keys sorted by hand (data, index, kind, snapshotId, timestamp, total, v). */
export const chunkDocument = ({ data, index, snapshotId, timestamp, total }) =>
  `{"data":"${Buffer.from(data).toString('base64')}","index":${index},"kind":"snapshotChunk","snapshotId":"${snapshotId}","timestamp":${timestamp},"total":${total},"v":1}`;
/** The vector's snapshot bytes cut into `size`-byte ranges as one response (fresh snapshotId unless given). */
export function chunkSnapshot(snapshot = Buffer.from(vector.snapshot, 'utf8'), { size = 32768, snapshotId = randomUUID(), timestamp = vector.timestamp } = {}) {
  const total = Math.ceil(snapshot.length / size);
  return Array.from({ length: total }, (_, index) => chunkDocument({ data: snapshot.subarray(index * size, (index + 1) * size), index, snapshotId, timestamp, total }));
}

/**
 * One own device with real libsignal state. `trustAll` makes it a relay-made ghost: it trusts any identity (iOS trusts
 * only its own), which is what lets it even TRY to talk to the desktop under a foreign identity.
 */
export function signalDevice({ aci, deviceId, identity = Buffer.from(IdentityKeyPair.generate().serialize()), registrationId = 4242 + deviceId, trustAll = false }) {
  const pair = IdentityKeyPair.deserialize(u8(identity));
  const ownKey = Buffer.from(pair.publicKey.serialize());
  const sessions = new Map(), prekeys = new Map(), signed = new Map(), kyber = new Map();
  const local = ProtocolAddress.new(aci, deviceId);
  const key = (a) => `${a.name()}.${a.deviceId()}`;
  const sessionStore = new (class extends SessionStore {
    async saveSession(a, r) { sessions.set(key(a), Buffer.from(r.serialize())); }
    async getSession(a) { const b = sessions.get(key(a)); return b ? SessionRecord.deserialize(u8(b)) : null; }
    async getExistingSessions(list) { return Promise.all(list.map((a) => this.getSession(a))); }
  })();
  const identityStore = new (class extends IdentityKeyStore {
    async getIdentityKey() { return pair.privateKey; }
    async getLocalRegistrationId() { return registrationId; }
    async saveIdentity() { return IdentityChange.NewOrUnchanged; }
    async isTrustedIdentity(_a, k, _d = Direction.Sending) { return trustAll || Buffer.from(k.serialize()).equals(ownKey); }
    async getIdentity() { return pair.publicKey; }
  })();
  const prekeyStore = new (class extends PreKeyStore {
    async savePreKey(id, r) { prekeys.set(id, r); } async getPreKey(id) { return prekeys.get(id); } async removePreKey(id) { prekeys.delete(id); }
  })();
  const signedStore = new (class extends SignedPreKeyStore {
    async saveSignedPreKey(id, r) { signed.set(id, r); } async getSignedPreKey(id) { return signed.get(id); }
  })();
  const kyberStore = new (class extends KyberPreKeyStore {
    async saveKyberPreKey(id, r) { kyber.set(id, r); } async getKyberPreKey(id) { return kyber.get(id); } async markKyberPreKeyUsed() {}
  })();
  // One signed, one Kyber last-resort and one one-time prekey, as msgr-server would hand out for this device.
  const spkPriv = PrivateKey.generate(), spkSig = pair.privateKey.sign(spkPriv.getPublicKey().serialize());
  signed.set(7, SignedPreKeyRecord.new(7, Date.now(), spkPriv.getPublicKey(), spkPriv, spkSig));
  const kem = KEMKeyPair.generate(), kemSig = pair.privateKey.sign(kem.getPublicKey().serialize());
  kyber.set(9, KyberPreKeyRecord.new(9, Date.now(), kem, kemSig));
  const otPriv = PrivateKey.generate();
  prekeys.set(11, PreKeyRecord.new(11, otPriv.getPublicKey(), otPriv));
  const b64 = (b) => Buffer.from(b).toString('base64');
  return {
    aci, deviceId, identity, registrationId, ownKey, sessions,
    /** GET /v1/keys/<aci>/<deviceId> as msgr-server answers it (src/keys/routes.ts toWireDevice): Kyber key RAW. */
    bundleBody: () => ({ identityKey: b64(ownKey), devices: [{ deviceId, registrationId,
      signedPreKey: { keyId: 7, publicKey: b64(spkPriv.getPublicKey().serialize()), signature: b64(spkSig) },
      preKey: { keyId: 11, publicKey: b64(otPriv.getPublicKey().serialize()) },
      pqPreKey: { keyId: 9, publicKey: b64(Buffer.from(kem.getPublicKey().serialize()).subarray(1)), signature: b64(kemSig) } }] }),
    /** Installs a session to another device from its published msgr-prekey-upload-v1 body (the desktop's PUT /v1/keys). */
    async installFromUpload(peer, upload, peerRegistrationId, { oneTimePq = false } = {}) {
      // oneTimePq (MSGR-11.63-DESKTOP): use the upload's first ONE-TIME Kyber key, as a server bundle fetch hands out first.
      const one = upload.oneTimePreKeys[0], spk = upload.signedPreKey, pq = oneTimePq ? upload.pqOneTimePreKeys[0] : upload.pqLastResortPreKey;
      const bundle = PreKeyBundle.new(peerRegistrationId, peer.deviceId, one ? one.keyId : null,
        one ? PublicKey.deserialize(u8(Buffer.from(one.publicKey, 'base64'))) : null, spk.keyId, PublicKey.deserialize(u8(Buffer.from(spk.publicKey, 'base64'))),
        u8(Buffer.from(spk.signature, 'base64')), PublicKey.deserialize(u8(Buffer.from(upload.identityKey, 'base64'))), pq.keyId,
        KEMPublicKey.deserialize(u8(Buffer.concat([Buffer.of(0x08), Buffer.from(pq.publicKey, 'base64')]))), u8(Buffer.from(pq.signature, 'base64')));
      await processPreKeyBundle(bundle, ProtocolAddress.new(peer.aci, peer.deviceId), local, sessionStore, identityStore);
    },
    /** Decrypts one envelope content from `fromDevice` (PreKeySignalMessage when it parses as one) to unpadded text. */
    async open(fromDevice, content) {
      const raw = u8(Buffer.from(content, 'base64')), from = ProtocolAddress.new(aci, fromDevice);
      let pre = null; try { pre = PreKeySignalMessage.deserialize(raw); } catch { pre = null; }
      const plain = pre ? await signalDecryptPreKey(pre, from, local, sessionStore, identityStore, prekeyStore, signedStore, kyberStore)
        : await signalDecrypt(SignalMessage.deserialize(raw), from, local, sessionStore, identityStore);
      return unpad(Buffer.from(plain)).toString('utf8');
    },
    /** Encrypts one padded document to `toDevice`; returns the base64 CiphertextMessage bytes (envelope content). */
    async seal(toDevice, text) {
      const m = await signalEncrypt(u8(pad160(Buffer.from(text, 'utf8'))), ProtocolAddress.new(aci, toDevice), local, sessionStore, identityStore);
      return Buffer.from(m.serialize()).toString('base64');
    },
  };
}

let guidSeq = 0;
export const nextGuid = () => `5e5e5e5e-0000-4000-8000-${String(++guidSeq).padStart(12, '0')}`;
/** A pushed `sync` envelope frame as msgr-server's DeviceConnection.drain() writes it. */
export const syncFrame = ({ guid = nextGuid(), sourceAci, sourceDeviceId = 1, content, timestamp = vector.timestamp }) =>
  JSON.stringify({ guid, type: 'sync', sourceAci, sourceDeviceId, timestamp, content });
