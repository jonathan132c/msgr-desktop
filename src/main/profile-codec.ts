import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

const buckets = { name: 128, about: 512 } as const;
type TextField = keyof typeof buckets;
type Field = TextField | 'avatar' | 'flags';
/** MSGR-33.8-DESKTOP: the flags field is one 32-byte bucket holding {"screenshotsAllowed": boolean}, zero padded. */
const flagsBucket = 32;
const flagsTrue = Buffer.from('{"screenshotsAllowed":true}'), flagsFalse = Buffer.from('{"screenshotsAllowed":false}');
const version = 1, nonceBytes = 12, tagBytes = 16, overhead = 1 + nonceBytes + tagBytes;
export const avatarMaxSealedBytes = 1_048_576;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export class ProfileCipherError extends Error {
  constructor() { super('profile cipher failed'); this.name = 'ProfileCipherError'; }
}

export function canonicalBase64(value: unknown, bytes: number): Buffer | null {
  if (typeof value !== 'string' || value.length !== Math.ceil(bytes / 3) * 4) return null;
  const decoded = Buffer.from(value, 'base64');
  return decoded.length === bytes && decoded.toString('base64') === value ? decoded : null;
}

export const profileKey = (value: unknown): string | undefined => canonicalBase64(value, 32) ? value as string : undefined;

export function profileFieldKey(key: Uint8Array, field: Field): Buffer {
  if (key.length !== 32) throw new ProfileCipherError();
  return Buffer.from(hkdfSync('sha256', key, Buffer.alloc(0), `msgr-profile-v1/${field}`, 32));
}

function validText(field: TextField, value: string): boolean {
  return (field !== 'name' || value.length > 0) && !value.includes('\0') && Buffer.byteLength(value) <= buckets[field]
    && Buffer.from(value, 'utf8').toString('utf8') === value;
}

function seal(key: Uint8Array, field: Field, plaintext: Uint8Array, nonce: Uint8Array): Buffer {
  const derived = profileFieldKey(key, field);
  try {
    if (nonce.length !== nonceBytes) throw new ProfileCipherError();
    const cipher = createCipheriv('aes-256-gcm', derived, nonce);
    return Buffer.concat([Buffer.from([version]), nonce, cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  } catch { throw new ProfileCipherError(); }
  finally { derived.fill(0); }
}

function open(key: Uint8Array, field: Field, sealed: Uint8Array): Buffer {
  const derived = profileFieldKey(key, field);
  let bytes: Buffer | undefined;
  try {
    if (sealed[0] !== version || sealed.length <= overhead) throw new ProfileCipherError();
    const cipher = createDecipheriv('aes-256-gcm', derived, sealed.subarray(1, 1 + nonceBytes));
    cipher.setAuthTag(sealed.subarray(-tagBytes));
    bytes = cipher.update(sealed.subarray(1 + nonceBytes, -tagBytes));
    return Buffer.concat([bytes, cipher.final()]);
  } catch { throw new ProfileCipherError(); }
  finally { bytes?.fill(0); derived.fill(0); }
}

export function createProfileCodec(nonce = () => randomBytes(nonceBytes)) {
  return Object.freeze({
    sealText(key: Uint8Array, field: TextField, value: string): string {
      if (!validText(field, value)) throw new ProfileCipherError();
      const padded = Buffer.alloc(buckets[field]);
      try {
        padded.write(value, 'utf8');
        return seal(key, field, padded, nonce()).toString('base64');
      } finally { padded.fill(0); }
    },
    openText(key: Uint8Array, field: TextField, value: string): string {
      const sealed = canonicalBase64(value, buckets[field] + overhead);
      if (!sealed) throw new ProfileCipherError();
      const padded = open(key, field, sealed);
      try {
        let end = padded.length;
        while (end > 0 && padded[end - 1] === 0) end--;
        const decoded = utf8.decode(padded.subarray(0, end));
        if (!validText(field, decoded)) throw new ProfileCipherError();
        return decoded;
      } catch { throw new ProfileCipherError(); }
      finally { padded.fill(0); }
    },
    /**
     * MSGR-33.8-DESKTOP: the phone's "allow screenshots" flag, read only (desktop never writes it). Fail closed: any
     * decrypt, padding, UTF-8 or JSON-shape doubt is null (no flag); only the exact two documents read true / false.
     */
    openFlags(key: Uint8Array, value: unknown): boolean | null {
      const sealed = canonicalBase64(value, flagsBucket + overhead);
      if (!sealed) return null;
      let padded: Buffer | undefined;
      try {
        padded = open(key, 'flags', sealed);
        if (padded.length !== flagsBucket) return null;
        let end = padded.length;
        while (end > 0 && padded[end - 1] === 0) end--;
        const body = padded.subarray(0, end);
        utf8.decode(body);
        return body.equals(flagsTrue) ? true : body.equals(flagsFalse) ? false : null;
      } catch { return null; }
      finally { padded?.fill(0); }
    },
    sealAvatar(key: Uint8Array, bytes: Uint8Array): Buffer {
      if (!bytes.length || bytes.length + overhead > avatarMaxSealedBytes) throw new ProfileCipherError();
      return seal(key, 'avatar', bytes, nonce());
    },
    openAvatar(key: Uint8Array, bytes: Uint8Array): Buffer {
      if (bytes.length > avatarMaxSealedBytes) throw new ProfileCipherError();
      return open(key, 'avatar', bytes);
    },
  });
}

export const profileCodec = createProfileCodec();
