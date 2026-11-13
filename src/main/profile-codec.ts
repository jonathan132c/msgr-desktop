import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { strictBase64 } from './sync-codec.js';

/** The single native profile-cipher-v1 owner. See msgr-ios/docs/profile-cipher.md. No publishing or IPC here. */
export const profileCipherVersion = 1, profileNonceBytes = 12, profileTagBytes = 16, profileOverhead = 29;
export const profileNameBytes = 128, profileAboutBytes = 512, profileAvatarMaxBytes = 1_048_576;
export type ProfileField = 'name' | 'about' | 'avatar';
const refused = () => new Error('profile cipher refused');
const segmenter = new Intl.Segmenter('und', { granularity: 'grapheme' });
const bucket = (field: 'name' | 'about') => field === 'name' ? profileNameBytes : profileAboutBytes;
/** Swift Character limits, UTF-8 byte limits and round-trip validity are enforced in BOTH directions. */
function textBytes(field: 'name' | 'about', text: string): Buffer {
  if (typeof text !== 'string' || text.includes('\0') || (field === 'name' && text === '')
    || text.length > 4096 || [...segmenter.segment(text)].length > (field === 'name' ? 64 : 140)) throw refused();
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length > bucket(field) || new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) !== text) { bytes.fill(0); throw refused(); }
  return bytes;
}
export interface ProfileCodec {
  sealName(key: Uint8Array, text: string): string;
  openName(key: Uint8Array, sealed: string): string;
  sealAbout(key: Uint8Array, text: string): string;
  openAbout(key: Uint8Array, sealed: string): string;
  sealAvatar(key: Uint8Array, jpeg: Uint8Array): Buffer;
  openAvatar(key: Uint8Array, sealed: Uint8Array): Buffer;
}
function codec(nonce: () => Uint8Array): ProfileCodec {
  const fieldKey = (key: Uint8Array, field: ProfileField): Buffer => {
    if (!(key instanceof Uint8Array) || key.length !== 32) throw refused();
    return Buffer.from(hkdfSync('sha256', key, Buffer.alloc(0), `msgr-profile-v1/${field}`, 32));
  };
  const seal = (key: Uint8Array, field: ProfileField, bytes: Uint8Array): Buffer => {
    let derived: Buffer | undefined;
    try {
      if (!(bytes instanceof Uint8Array) || (field === 'avatar' && bytes.length + profileOverhead > profileAvatarMaxBytes)) throw refused();
      derived = fieldKey(key, field);
      const iv = nonce();
      if (!(iv instanceof Uint8Array) || iv.length !== profileNonceBytes) throw refused();
      const cipher = createCipheriv('aes-256-gcm', derived, iv, { authTagLength: profileTagBytes });
      return Buffer.concat([Buffer.from([profileCipherVersion]), iv, cipher.update(bytes), cipher.final(), cipher.getAuthTag()]);
    } catch { throw refused(); } finally { derived?.fill(0); }
  };
  const open = (key: Uint8Array, field: ProfileField, bytes: Uint8Array): Buffer => {
    let derived: Buffer | undefined;
    try {
      if (!(bytes instanceof Uint8Array) || bytes.length < profileOverhead || bytes[0] !== profileCipherVersion
        || (field === 'avatar' ? bytes.length > profileAvatarMaxBytes : bytes.length !== bucket(field) + profileOverhead)) throw refused();
      derived = fieldKey(key, field);
      const decipher = createDecipheriv('aes-256-gcm', derived, bytes.subarray(1, 13), { authTagLength: profileTagBytes });
      decipher.setAuthTag(bytes.subarray(bytes.length - profileTagBytes));
      // Do not expose even a prefix before authentication succeeds.
      const prefix = decipher.update(bytes.subarray(13, bytes.length - profileTagBytes));
      try { return Buffer.concat([prefix, decipher.final()]); } finally { prefix.fill(0); }
    } catch { throw refused(); } finally { derived?.fill(0); }
  };
  const sealText = (key: Uint8Array, field: 'name' | 'about', text: string): string => {
    let bytes: Buffer | undefined, padded: Buffer | undefined;
    try { bytes = textBytes(field, text); padded = Buffer.alloc(bucket(field)); bytes.copy(padded); return seal(key, field, padded).toString('base64'); }
    catch { throw refused(); } finally { bytes?.fill(0); padded?.fill(0); }
  };
  const openText = (key: Uint8Array, field: 'name' | 'about', encoded: string): string => {
    let plain: Buffer | undefined, checked: Buffer | undefined;
    try {
      if (typeof encoded !== 'string' || encoded.length > 724) throw refused();
      const sealed = strictBase64(encoded, bucket(field) + profileOverhead);
      if (!sealed) throw refused();
      plain = open(key, field, sealed);
      let end = plain.length;
      while (end > 0 && plain[end - 1] === 0) end--;
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(plain.subarray(0, end));
      checked = textBytes(field, text);
      return text;
    } catch { throw refused(); } finally { plain?.fill(0); checked?.fill(0); }
  };
  return Object.freeze({ sealName: (key: Uint8Array, text: string) => sealText(key, 'name', text),
    openName: (key: Uint8Array, text: string) => openText(key, 'name', text),
    sealAbout: (key: Uint8Array, text: string) => sealText(key, 'about', text),
    openAbout: (key: Uint8Array, text: string) => openText(key, 'about', text),
    sealAvatar: (key: Uint8Array, bytes: Uint8Array) => seal(key, 'avatar', bytes),
    openAvatar: (key: Uint8Array, bytes: Uint8Array) => open(key, 'avatar', bytes) });
}
/** Production has no nonce option. Every operation obtains fresh system randomness. */
export const profileCodec: ProfileCodec = codec(() => randomBytes(profileNonceBytes));
/** Vector tests ONLY. Never composed in main.ts or reachable through IPC. */
export function profileCodecForVectorTests(nonce: Uint8Array): ProfileCodec {
  if (!(nonce instanceof Uint8Array) || nonce.length !== profileNonceBytes) throw refused();
  const fixed = Buffer.from(nonce);
  return codec(() => Buffer.from(fixed));
}
