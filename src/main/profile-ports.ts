import { signedUrl } from './attachments-codec.js';
import { isLowerUuid } from './sync-codec.js';
import type { httpsAuthed } from './unlink-ports.js';
import type { DeviceAuth } from './unlink.js';

/**
 * Production client of the profile read route (MSGR-15.18-DESKTOP), main process only; the renderer keeps connect-src 'none'.
 * GET /v1/profile/<aci> (msgr-server MSGR-2.2-SERVER, transcribed from msgr-ios docs/profile-cipher.md "What the server sees" and
 * MsgrAPI WireTypes+Profile.swift ProfileResponse) over unlink-ports httpsAuthed: https only, the validated dist/server-config.json
 * origin, this device's Basic auth in a header, bounded body, no redirects. The 200 body carries ONLY ciphertexts
 * (nameCiphertext, aboutCiphertext), the account's public identity key, the opaque updatedAt version token (equality only)
 * and a short-lived presigned avatarUrl (present only with an avatar); unknown fields are ignored as the producer's Codable
 * does, a missing or mistyped required field is `offline` (never trusted). 404 is `missing` (no profile published). The
 * avatar ciphertext itself is fetched by the caller over attachment-ports signedTransfer (a bare signed GET, never an
 * Authorization header). This piece never publishes: PUT /v1/profile and the avatar upload are the edit piece's. Nothing
 * here logs; no request carries a profile key, a name or any plaintext.
 */
type Authed = ReturnType<typeof httpsAuthed>;
export const profilePath = (aci: string) => `/v1/profile/${aci}`;
/** Two base64 ciphertexts (at most 4096 decoded bytes each on the server), a key, a token and an URL: 16 KiB is ample. */
export const profileResponseLimit = 16_384;
export type ProfileAnswer = Readonly<{ kind: 'found'; nameCiphertext: string; aboutCiphertext: string; updatedAt: string; avatarUrl: string | null }
  | { kind: 'missing' } | { kind: 'offline' }>;
export interface ProfileClient {
  /** GET /v1/profile/<aci>; never throws. */
  get(aci: string): Promise<ProfileAnswer>;
}
const parse = (body: Uint8Array): unknown => { try { return JSON.parse(Buffer.from(body).toString('utf8')) as unknown; } catch { return null; } };
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const bounded = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

/** The 200 body as the producer reads it; null when a required field is missing or mistyped, or avatarUrl is not https. */
export function decodeProfile(body: Uint8Array): Extract<ProfileAnswer, { kind: 'found' }> | null {
  const v = parse(body);
  if (!isObject(v) || !bounded(v.nameCiphertext, 8192) || !bounded(v.aboutCiphertext, 8192) || !bounded(v.identityKey, 1024) || !bounded(v.updatedAt, 256)) return null;
  const url = v.avatarUrl === undefined || v.avatarUrl === null ? null : signedUrl(v.avatarUrl);
  if (v.avatarUrl !== undefined && v.avatarUrl !== null && url === null) return null;
  return Object.freeze({ kind: 'found', nameCiphertext: v.nameCiphertext, aboutCiphertext: v.aboutCiphertext, updatedAt: v.updatedAt, avatarUrl: url ? url.href : null });
}

export function httpsProfiles(send: Authed, auth: () => DeviceAuth | null): ProfileClient {
  return Object.freeze({
    get: async (aci: string): Promise<ProfileAnswer> => {
      const a = auth();
      if (!a || !isLowerUuid(aci)) return { kind: 'offline' };
      let answer: { status: number; body: Uint8Array };
      try { answer = await send('GET', profilePath(aci), a); } catch { return { kind: 'offline' }; }
      if (answer.status === 404) return { kind: 'missing' };
      return (answer.status === 200 ? decodeProfile(answer.body) : null) ?? { kind: 'offline' };
    },
  });
}
