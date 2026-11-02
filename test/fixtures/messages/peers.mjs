// TEST BUILD ONLY (MSGR-14.1-DESKTOP): other accounts' devices, played with the REAL pinned @signalapp/libsignal-client and
// in-memory stores, as msgr-ios's MessageSender / EnvelopeProcessor behave (docs/content-schema.md, MSGR-4.6-IOS 1:1,
// MSGR-6.3-IOS sender-key groups). Each device publishes a bundle in msgr-server's GET /v1/keys/:aci/:deviceId wire shape
// (Kyber key raw), installs a session to the desktop from its published msgr-prekey-upload-v1 body, seals and opens 1:1
// documents (envelope type from the CiphertextMessage type), and hands out / uses a group sender key. Content documents
// are written HERE, independently of the production codec (keys sorted by fixtures/account-sync/phone.mjs `canonical`, zero
// padding to the next multiple of 160 by fixtures/sync/phone.mjs `pad160`). No retained iOS-made ciphertext is claimed:
// envelopes are encrypted at test time by real libsignal on both ends.
import { randomUUID } from 'node:crypto';
import { CiphertextMessageType, Direction, groupDecrypt, groupEncrypt, IdentityChange, IdentityKeyPair, IdentityKeyStore, KEMKeyPair, KEMPublicKey, KyberPreKeyRecord,
  KyberPreKeyStore, PreKeyBundle, PreKeyRecord, PreKeySignalMessage, PreKeyStore, PrivateKey, processPreKeyBundle, processSenderKeyDistributionMessage, ProtocolAddress, PublicKey,
  SenderKeyDistributionMessage, SenderKeyRecord, SenderKeyStore, SessionRecord, SessionStore, signalDecrypt, signalDecryptPreKey, signalEncrypt,
  SignalMessage, SignedPreKeyRecord, SignedPreKeyStore } from '@signalapp/libsignal-client';
import { canonical } from '../account-sync/phone.mjs';
import { pad160 } from '../sync/phone.mjs';

const u8 = (b) => new Uint8Array(b);
const b64 = (b) => Buffer.from(b).toString('base64');
const unpad = (bytes) => { let end = bytes.length; while (end > 0 && bytes[end - 1] === 0) end--; return Buffer.from(bytes.subarray(0, end)); };
/** The producer's v1 text document (docs/content-schema.md), as plain data; `canonical(textDoc(...))` is its exact text. */
export const textDoc = (timestamp, body, extra = {}) => ({ v: 1, kind: 'text', timestamp, body, ...extra });

/**
 * One device of another account with real libsignal state. `identity` shares an account identity across that account's
 * devices; `trustAll` (an attacker's device) trusts any identity so it can even try to talk to the desktop.
 */
export function peerDevice({ aci, deviceId = 1, identity = Buffer.from(IdentityKeyPair.generate().serialize()), registrationId = 7000 + deviceId }) {
  const pair = IdentityKeyPair.deserialize(u8(identity));
  const sessions = new Map(), prekeys = new Map(), signed = new Map(), kyber = new Map(), senderKeys = new Map();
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
    async isTrustedIdentity(_a, _k, _d = Direction.Sending) { return true; }
    async getIdentity() { return null; }
  })();
  const prekeyStore = new (class extends PreKeyStore {
    async savePreKey(id, r) { prekeys.set(id, r); } async getPreKey(id) { return prekeys.get(id); } async removePreKey(id) { prekeys.delete(id); }
  })();
  const signedStore = new (class extends SignedPreKeyStore { async saveSignedPreKey(id, r) { signed.set(id, r); } async getSignedPreKey(id) { return signed.get(id); } })();
  const kyberStore = new (class extends KyberPreKeyStore {
    async saveKyberPreKey(id, r) { kyber.set(id, r); } async getKyberPreKey(id) { return kyber.get(id); } async markKyberPreKeyUsed() {}
  })();
  const senderKeyStore = new (class extends SenderKeyStore {
    async saveSenderKey(a, id, r) { senderKeys.set(`${key(a)}.${id}`, Buffer.from(r.serialize())); }
    async getSenderKey(a, id) { const b = senderKeys.get(`${key(a)}.${id}`); return b ? SenderKeyRecord.deserialize(u8(b)) : null; }
  })();
  const spkPriv = PrivateKey.generate(), spkSig = pair.privateKey.sign(spkPriv.getPublicKey().serialize());
  signed.set(7, SignedPreKeyRecord.new(7, Date.now(), spkPriv.getPublicKey(), spkPriv, spkSig));
  const kem = KEMKeyPair.generate(), kemSig = pair.privateKey.sign(kem.getPublicKey().serialize());
  kyber.set(9, KyberPreKeyRecord.new(9, Date.now(), kem, kemSig));
  const otPriv = PrivateKey.generate();
  prekeys.set(11, PreKeyRecord.new(11, otPriv.getPublicKey(), otPriv));
  const device = {
    aci, deviceId, identity, registrationId, identityKey: Buffer.from(pair.publicKey.serialize()),
    /** GET /v1/keys/<aci>/<deviceId> as msgr-server answers it (src/keys/routes.ts toWireDevice): Kyber key RAW. */
    bundleBody: () => ({ identityKey: b64(pair.publicKey.serialize()), devices: [{ deviceId, registrationId,
      signedPreKey: { keyId: 7, publicKey: b64(spkPriv.getPublicKey().serialize()), signature: b64(spkSig) },
      preKey: { keyId: 11, publicKey: b64(otPriv.getPublicKey().serialize()) },
      pqPreKey: { keyId: 9, publicKey: b64(Buffer.from(kem.getPublicKey().serialize()).subarray(1)), signature: b64(kemSig) } }] }),
    /** Installs a session to the desktop (`to` = {aci, deviceId}) from its published msgr-prekey-upload-v1 body. */
    async installFromUpload(to, upload, toRegistrationId) {
      const one = upload.oneTimePreKeys[0], spk = upload.signedPreKey, pq = upload.pqLastResortPreKey;
      const bundle = PreKeyBundle.new(toRegistrationId, to.deviceId, one ? one.keyId : null,
        one ? PublicKey.deserialize(u8(Buffer.from(one.publicKey, 'base64'))) : null, spk.keyId, PublicKey.deserialize(u8(Buffer.from(spk.publicKey, 'base64'))),
        u8(Buffer.from(spk.signature, 'base64')), PublicKey.deserialize(u8(Buffer.from(upload.identityKey, 'base64'))), pq.keyId,
        KEMPublicKey.deserialize(u8(Buffer.concat([Buffer.of(0x08), Buffer.from(pq.publicKey, 'base64')]))), u8(Buffer.from(pq.signature, 'base64')));
      await processPreKeyBundle(bundle, ProtocolAddress.new(to.aci, to.deviceId), local, sessionStore, identityStore);
    },
    hasSession: (to) => sessions.has(`${to.aci}.${to.deviceId}`),
    /** Seals one document (object or exact text) to `to`: {type, content} as a PUT /v1/messages item carries them. */
    async seal(to, doc) {
      const text = typeof doc === 'string' ? doc : canonical(doc);
      const m = await signalEncrypt(u8(pad160(Buffer.from(text, 'utf8'))), ProtocolAddress.new(to.aci, to.deviceId), local, sessionStore, identityStore);
      return { type: m.type() === CiphertextMessageType.PreKey ? 'prekey' : 'ciphertext', content: b64(m.serialize()) };
    },
    /** Decrypts one item `from` {aci, deviceId} sent (PreKeySignalMessage when it parses as one) to its unpadded text. */
    async open(from, content) {
      const raw = u8(Buffer.from(content, 'base64')), address = ProtocolAddress.new(from.aci, from.deviceId);
      let pre = null; try { pre = PreKeySignalMessage.deserialize(raw); } catch { pre = null; }
      const plain = pre ? await signalDecryptPreKey(pre, address, local, sessionStore, identityStore, prekeyStore, signedStore, kyberStore)
        : await signalDecrypt(SignalMessage.deserialize(raw), address, local, sessionStore, identityStore);
      return unpad(Buffer.from(plain)).toString('utf8');
    },
    /** This device's senderKeyDistribution document for `groupId` (MSGR-6.3-IOS: sent 1:1 before the first group message). */
    async distribution(groupId) {
      const skdm = await SenderKeyDistributionMessage.create(local, groupId, senderKeyStore);
      return { v: 1, kind: 'senderKeyDistribution', groupId, distributionMessage: b64(skdm.serialize()) };
    },
    /** One group message: the padded document groupEncrypt-ed ONCE with this device's sender key for `groupId`. */
    async groupSeal(groupId, doc) {
      const m = await groupEncrypt(local, groupId, senderKeyStore, u8(pad160(Buffer.from(typeof doc === 'string' ? doc : canonical(doc), 'utf8'))));
      return b64(m.serialize());
    },
    /** Stores the sender key `from` {aci, deviceId} handed out 1:1 (MSGR-6.3-IOS processSenderKeyDistributionMessage). */
    async processDistribution(from, distributionMessage) {
      await processSenderKeyDistributionMessage(ProtocolAddress.new(from.aci, from.deviceId), SenderKeyDistributionMessage.deserialize(u8(Buffer.from(distributionMessage, 'base64'))), senderKeyStore);
    },
    /** groupDecrypt-s one group copy `from` sent with the sender key it handed out; throws without that key. */
    async groupOpen(from, content) {
      return unpad(Buffer.from(await groupDecrypt(ProtocolAddress.new(from.aci, from.deviceId), senderKeyStore, u8(Buffer.from(content, 'base64'))))).toString('utf8');
    },
  };
  return device;
}

let guidSeq = 0;
export const nextGuid = () => `7e7e7e7e-0000-4000-8000-${String(++guidSeq).padStart(12, '0')}`;
/** A pushed envelope frame as msgr-server's DeviceConnection.drain() writes it (groupId only on a group copy). */
export const messageFrame = ({ guid = nextGuid(), type, sourceAci, sourceDeviceId, timestamp, content, groupId }) =>
  JSON.stringify({ guid, type, sourceAci, sourceDeviceId, timestamp, content, ...(groupId ? { groupId } : {}) });
export const strangerAci = () => randomUUID();
