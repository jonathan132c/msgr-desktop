import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/**
 * The ONE profile codec (MSGR-15.18-DESKTOP), main process only: profile-cipher-v1 exactly as its producer defines it
 * (msgr-ios docs/profile-cipher.md, MSGR-2.9-IOS; vectors retained byte for byte in test/fixtures/profile/vectors.json). It owns
 * sealing AND opening of all three fields and enforces every limit itself; resolving other people's profiles (profile.ts)
 * and the later edit piece both call it and never add crypto or validation of their own, nor a field.
 *   - field key: HKDF-SHA256 over the account's 32-byte profile key, empty salt, info msgr-profile-v1/<name|about|avatar>,
 *     32 bytes (so a ciphertext of one field never opens as another);
 *   - seal: AES-256-GCM, a fresh random 12-byte nonce per seal, no associated data, a 16-byte tag; the sealed form is
 *     0x01 || nonce || ciphertext || tag (any other version byte is refused);
 *   - name: UTF-8 zero-padded to exactly nameBucket (128) bytes, standard padded base64 (nameCiphertext); over 128 bytes,
 *     containing NUL or empty is REFUSED, never truncated. about: the same with aboutBucket (512); it may be empty;
 *   - avatar: the JPEG bytes sealed once, unpadded, raw; a sealed avatar over maxSealedAvatarBytes (1,048,576) is refused;
 *   - open: base64-decode (name / about), check the version byte and length, authenticate and decrypt with the field key,
 *     strip every trailing 0x00 (name / about) and read strict UTF-8. ANY failure (not base64, a wrong version, too short, a
 *     bad tag from a wrong key or a tampered byte, an empty name) is ONE error type, ProfileCipherError, with no detail:
 *     the caller keeps whatever it had before.
 * Production draws its nonce from randomBytes; createProfileCodec(nonce) exists only for the vector test's fixed nonce. Field
 * keys and padded plaintexts are zeroed after use. Nothing here logs, stores or sends anything.
 */
export const profileVersion = 0x01, profileKeyBytes = 32, nonceBytes = 12, tagBytes = 16;
export const nameBucket = 128, aboutBucket = 512, maxSealedAvatarBytes = 1_048_576;
export const profileFields = Object.freeze(['name', 'about', 'avatar'] as const);
export type ProfileField = (typeof profileFields)[number];
const overhead = 1 + nonceBytes + tagBytes;

/** The ONE error every refusal of the codec throws (seal or open); it carries no detail. */
export class ProfileCipherError extends Error {
  constructor() { super('profile cipher refused'); this.name = 'ProfileCipherError'; }
}
const refused = (): never => { throw new ProfileCipherError(); };

/** The 32-byte AES key of `field` under `profileKey` (the caller zeroes it). */
export function profileFieldKey(profileKey: Uint8Array, field: ProfileField): Buffer {
  if (!(profileKey instanceof Uint8Array) || profileKey.length !== profileKeyBytes || !profileFields.includes(field)) refused();
  return Buffer.from(hkdfSync('sha256', profileKey, Buffer.alloc(0), Buffer.from(`msgr-profile-v1/${field}`, 'utf8'), 32));
}

function seal(profileKey: Uint8Array, field: ProfileField, plaintext: Uint8Array, nonce: Buffer): Buffer {
  if (nonce.length !== nonceBytes) refused();
  const key = profileFieldKey(profileKey, field);
  try {
    const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: tagBytes });
    const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return Buffer.concat([Buffer.of(profileVersion), nonce, body, cipher.getAuthTag()]);
  } finally { key.fill(0); }
}
function open(profileKey: Uint8Array, field: ProfileField, sealed: Uint8Array): Buffer {
  if (!(sealed instanceof Uint8Array) || sealed.length < overhead || sealed[0] !== profileVersion) refused();
  const key = profileFieldKey(profileKey, field), bytes = Buffer.from(sealed);
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(1, 1 + nonceBytes), { authTagLength: tagBytes });
    decipher.setAuthTag(bytes.subarray(bytes.length - tagBytes));
    return Buffer.concat([decipher.update(bytes.subarray(1 + nonceBytes, bytes.length - tagBytes)), decipher.final()]);
  } catch { return refused(); } finally { key.fill(0); }
}
/** Standard padded base64 only (the producer's encoding); anything else is refused, never guessed. */
function strictBase64(text: unknown): Buffer {
  if (typeof text !== 'string' || text.length === 0 || text.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) refused();
  const bytes = Buffer.from(text as string, 'base64');
  if (bytes.toString('base64') !== text) refused();
  return bytes;
}
// U+FEFF belongs to the encrypted text, not a transport BOM. Only trailing NUL padding may be stripped on open.
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
function sealText(profileKey: Uint8Array, field: 'name' | 'about', text: string, bucket: number, nonce: Buffer): string {
  if (typeof text !== 'string' || text.includes('\u0000') || (field === 'name' && text === '')) refused();
  const raw = Buffer.from(text, 'utf8');
  if (raw.length > bucket || raw.toString('utf8') !== text) refused();
  const padded = Buffer.alloc(bucket); raw.copy(padded);
  try { return seal(profileKey, field, padded, nonce).toString('base64'); } finally { padded.fill(0); raw.fill(0); }
}
function openText(profileKey: Uint8Array, field: 'name' | 'about', ciphertext: string, bucket: number): string {
  const sealed = strictBase64(ciphertext);
  if (sealed.length !== overhead + bucket) refused();
  const padded = open(profileKey, field, sealed);
  try {
    let end = padded.length;
    while (end > 0 && padded[end - 1] === 0) end--;
    const body = padded.subarray(0, end);
    if (body.includes(0) || (field === 'name' && end === 0)) refused();
    try { return utf8.decode(body); } catch { return refused(); }
  } finally { padded.fill(0); }
}

export interface ProfileCodec {
  /** nameCiphertext of `name`; throws ProfileCipherError for an empty name, one over 128 UTF-8 bytes or one holding NUL. */
  sealName(profileKey: Uint8Array, name: string): string;
  openName(profileKey: Uint8Array, nameCiphertext: string): string;
  /** aboutCiphertext of `about` ('' allowed); throws over 512 UTF-8 bytes or holding NUL. */
  sealAbout(profileKey: Uint8Array, about: string): string;
  openAbout(profileKey: Uint8Array, aboutCiphertext: string): string;
  /** The raw sealed avatar (what the presigned PUT carries); throws when the sealed form would exceed 1,048,576 bytes. */
  sealAvatar(profileKey: Uint8Array, jpeg: Uint8Array): Buffer;
  /** The avatar's plaintext bytes (the caller zeroes them); throws on any failure. */
  openAvatar(profileKey: Uint8Array, sealed: Uint8Array): Buffer;
}
/** `nonce` is production's randomBytes; only the vector test passes a fixed one. */
export function createProfileCodec(nonce: () => Buffer = () => randomBytes(nonceBytes)): ProfileCodec {
  return Object.freeze({
    sealName: (profileKey: Uint8Array, name: string) => sealText(profileKey, 'name', name, nameBucket, nonce()),
    openName: (profileKey: Uint8Array, ciphertext: string) => openText(profileKey, 'name', ciphertext, nameBucket),
    sealAbout: (profileKey: Uint8Array, about: string) => sealText(profileKey, 'about', about, aboutBucket, nonce()),
    openAbout: (profileKey: Uint8Array, ciphertext: string) => openText(profileKey, 'about', ciphertext, aboutBucket),
    sealAvatar: (profileKey: Uint8Array, jpeg: Uint8Array) => {
      if (!(jpeg instanceof Uint8Array) || jpeg.length === 0 || jpeg.length + overhead > maxSealedAvatarBytes) refused();
      return seal(profileKey, 'avatar', jpeg, nonce());
    },
    openAvatar: (profileKey: Uint8Array, sealed: Uint8Array) => {
      if (!(sealed instanceof Uint8Array) || sealed.length > maxSealedAvatarBytes) refused();
      return open(profileKey, 'avatar', sealed);
    },
  });
}
/** The production codec (fresh random nonce per seal). */
export const profileCodec = createProfileCodec();
