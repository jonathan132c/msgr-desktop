import { signedUrl } from './attachments-codec.js';
import { avatarMaxSealedBytes } from './profile-codec.js';
import type { DeviceAuth } from './unlink.js';

/**
 * The production relay client of the own-profile editor (MSGR-15.1-DESKTOP), main process only; the renderer keeps
 * connect-src 'none'. It speaks msgr-server over unlink-ports httpsAuthed (https only, the validated server origin, this
 * device's Basic auth, bounded body, no redirects). Route facts are transcribed from msgr-server src/profiles/routes.ts
 * (MSGR-2.2-SERVER, server-owned contract contracts/msgr-1-13-server.yaml):
 *   - PUT /v1/profile {nameCiphertext, aboutCiphertext, avatarKey?} -> 204 saved; 400 (an avatarKey not issued to this
 *     account, or a ciphertext off its schema) -> `refused`; anything else, a transport error or no credentials -> `offline`.
 *     An omitted avatarKey REMOVES the avatar (the server deletes the previous object), so the caller sends the current key
 *     to keep it.
 *   - POST /v1/profile/avatar/upload-url {contentLength = the SEALED avatar's size, 1..1,048,576} -> 200 {avatarKey,
 *     uploadUrl, uploadHeaders: {content-length}}; the answer is re-derived WHOLE (exactly those keys, an avatarKey of the
 *     server's avatars/<this aci>/<22 base64url> form, an https URL, exactly the signed content-length the request named) or
 *     refused (`offline`). The presigned PUT itself is attachment-ports.ts signedTransfer.put (exactly the signed headers).
 *   - MSGR-33.8-DESKTOP: the body NEVER carries the phone-owned screenshots-flag field (MSGR-33.2-SERVER: an omitted one keeps
 *     the stored value, so a desktop save never resets the phone's setting); desktop only reads it (profile.ts), never writes it.
 * Ciphertexts, the avatarKey and the signed URL never leave the main process except in these requests; nothing is logged.
 */
type Authed = (method: 'GET' | 'DELETE' | 'PUT' | 'POST', path: string, auth: DeviceAuth, body?: string) => Promise<{ status: number; body: Uint8Array }>;
export const profilePath = '/v1/profile';
export const avatarUploadPath = '/v1/profile/avatar/upload-url';
/** A bound on any answer of these two routes (an upload-url answer is a key and a signed URL). */
export const profileEditResponseLimit = 16_384;
/** msgr-server AVATAR_KEY_PATTERN, with the owner part bound to this account's aci. */
export const avatarKeyFor = (aci: string) => new RegExp(`^avatars/${aci}/[A-Za-z0-9_-]{22}$`);

export type ProfileWrite = Readonly<{ nameCiphertext: string; aboutCiphertext: string; avatarKey: string | null }>;
export type AvatarUpload = Readonly<{ avatarKey: string; uploadUrl: string; uploadHeaders: Readonly<Record<string, string>> }>;
export interface ProfileRelay {
  /** PUT /v1/profile: `saved` on 204, `refused` on 400, else `offline`. */
  put(write: ProfileWrite): Promise<'saved' | 'refused' | 'offline'>;
  /** POST upload-url for `contentLength` sealed bytes: the re-derived slot, or null (any other answer, off-shape, offline). */
  uploadSlot(contentLength: number): Promise<AvatarUpload | null>;
}

const parse = (body: Uint8Array): unknown => { try { return JSON.parse(Buffer.from(body).toString('utf8')) as unknown; } catch { return null; } };
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const exactly = (v: unknown, keys: readonly string[]): v is Record<string, unknown> => isObject(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));

/** The upload-url answer re-derived whole for `aci` and `contentLength`, or null. */
export function decodeAvatarUpload(body: Uint8Array, aci: string, contentLength: number): AvatarUpload | null {
  const v = parse(body);
  if (!exactly(v, ['avatarKey', 'uploadUrl', 'uploadHeaders']) || typeof v.avatarKey !== 'string' || !avatarKeyFor(aci).test(v.avatarKey)
    || !signedUrl(v.uploadUrl) || !exactly(v.uploadHeaders, ['content-length']) || v.uploadHeaders['content-length'] !== String(contentLength)) return null;
  return Object.freeze({ avatarKey: v.avatarKey, uploadUrl: v.uploadUrl as string, uploadHeaders: Object.freeze({ 'content-length': String(contentLength) }) });
}

export function httpsProfileEdit(send: Authed, account: () => { aci: string; auth: DeviceAuth } | null): ProfileRelay {
  return Object.freeze({
    put: async (write: ProfileWrite) => {
      const a = account();
      if (!a) return 'offline' as const;
      const body = JSON.stringify({ nameCiphertext: write.nameCiphertext, aboutCiphertext: write.aboutCiphertext,
        ...(write.avatarKey === null ? {} : { avatarKey: write.avatarKey }) });
      let answer: { status: number; body: Uint8Array };
      try { answer = await send('PUT', profilePath, a.auth, body); } catch { return 'offline' as const; }
      return answer.status === 204 ? 'saved' as const : answer.status === 400 ? 'refused' as const : 'offline' as const;
    },
    uploadSlot: async (contentLength: number) => {
      const a = account();
      if (!a || !Number.isSafeInteger(contentLength) || contentLength < 1 || contentLength > avatarMaxSealedBytes) return null;
      let answer: { status: number; body: Uint8Array };
      try { answer = await send('POST', avatarUploadPath, a.auth, JSON.stringify({ contentLength })); } catch { return null; }
      return answer.status === 200 ? decodeAvatarUpload(answer.body, a.aci, contentLength) : null;
    },
  });
}
