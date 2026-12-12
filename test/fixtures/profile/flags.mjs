// MSGR-33.8-DESKTOP: an independent node:crypto sealer of the phone's profile "allow screenshots" flag (the producer's side; desktop
// only ever OPENS it). Written from the wire contract, not from src/main/profile-codec.ts: HKDF-SHA256(profile key, empty salt, info
// "msgr-profile-v1/flags") -> AES-256-GCM, one 32-byte zero-padded bucket, sealed = version 1 || nonce(12) || ciphertext || tag(16).
import { createCipheriv, hkdfSync } from 'node:crypto';

export const profileKeyBytes = Buffer.alloc(32, 0x11);
export const profileKeyBase64 = profileKeyBytes.toString('base64');
export const fixedNonce = Buffer.alloc(12, 0x22);
/** The board's two published strings under the 0x11 x 32 key and the 0x22 x 12 nonce (MSGR-33.8-DESKTOP AC1). */
export const flagsFieldKeyHex = 'b3e30dadc8f72c5589a137d39a1d243ad60abee4257c5179bdb19f353f787ee7';
export const flagsTrueVector = 'ASIiIiIiIiIiIiIiIvq9mvSpXiHLI6Efj/Mgg0XHAxicJJqc/FlBVBTpQKZfvZWg2BTkpVjr5jqzrQWpqw==';
export const flagsFalseVector = 'ASIiIiIiIiIiIiIiIvq9mvSpXiHLI6Efj/Mgg0XHAxicJJqO70BXTGnpQKZfCnFCtSrUh5mGHTmNTkTEtA==';

export const fieldKey = (key, field) => Buffer.from(hkdfSync('sha256', key, Buffer.alloc(0), `msgr-profile-v1/${field}`, 32));

/** Seals an arbitrary plaintext (padded with zeros to `bucket`) under `field`'s key: the tamper cases build on this. */
export function sealRaw(key, plaintext, { field = 'flags', nonce = fixedNonce, bucket = 32, version = 1 } = {}) {
  const padded = Buffer.alloc(bucket);
  Buffer.from(plaintext).copy(padded);
  const derived = fieldKey(key, field), cipher = createCipheriv('aes-256-gcm', derived, nonce);
  return Buffer.concat([Buffer.from([version]), nonce, cipher.update(padded), cipher.final(), cipher.getAuthTag()]).toString('base64');
}

/** The phone's flag: the canonical {"screenshotsAllowed": allowed} document. */
export const sealFlags = (key, allowed, options) => sealRaw(key, JSON.stringify({ screenshotsAllowed: allowed }), options);
