import { confirmPath, reservePath } from './onboarding-ports.js';
import type { httpsAuthed } from './unlink-ports.js';
import type { DeviceAuth } from './unlink.js';

/**
 * Production clients of Settings > Username (MSGR-16.4-DESKTOP), main process only; the renderer keeps connect-src 'none'.
 * Both speak msgr-server over unlink-ports httpsAuthed (https only, the validated dist/server-config.json origin, this device's
 * Basic auth, bounded body, no redirects). Route facts are transcribed from msgr-server src/accounts/username-routes.ts
 * (MSGR-2.1) and username-link-routes.ts (MSGR-2.4); no published producer contract record exists for either
 * (contracts/msgr-16-4-desktop.yaml says so).
 *   - change (MSGR-2.1): PUT /v1/accounts/username/reserve {nickname} -> 200 {username, reservationToken}; the answer is mapped
 *     EXACTLY as msgr-ios UsernameManager maps it (the phone of record): 409 -> no-free-number (DISCRIMINATORS_EXHAUSTED), any
 *     422 -> not-allowed (INVALID_NICKNAME / NICKNAME_RESERVED), anything else (incl. a body off that exact shape) -> offline;
 *     PUT /v1/accounts/username/confirm {reservationToken} -> 204 confirmed / 410 expired / else offline.
 *   - link (MSGR-2.4): POST /v1/accounts/username/link {usernameCiphertext: unpadded base64url, 1..128 bytes} -> 200 {linkId}
 *     (a fresh random id that REPLACES the account's previous one) / 409 USERNAME_NOT_SET -> no-username / else offline.
 *     The unauthenticated GET /v1/accounts/username/link/:linkId is the resolver's (a phone or a browser), never called here.
 * The reservation token and the ciphertext never leave the main process except in these requests; nothing is logged.
 */
type Authed = ReturnType<typeof httpsAuthed>;
export const linkPath = '/v1/accounts/username/link';
export const linkResponseLimit = 4096;
/** msgr-server LINK_ID_PATTERN: lowercase hex of the 16 random link-id bytes. */
export const linkIdPattern = /^[0-9a-f]{32}$/;
/** msgr-server MAX_USERNAME_CIPHERTEXT_BYTES. */
export const maxLinkCiphertextBytes = 128;

export type ChangeReservation = Readonly<{ kind: 'reserved'; username: string; token: string } | { kind: 'not-allowed' } | { kind: 'no-free-number' } | { kind: 'offline' }>;
export interface UsernameChangeClient {
  reserve(nickname: string): Promise<ChangeReservation>;
  confirm(token: string): Promise<'confirmed' | 'expired' | 'offline'>;
}
export type MintAnswer = Readonly<{ kind: 'minted'; linkId: string } | { kind: 'no-username' } | { kind: 'offline' }>;
export interface UsernameLinkClient {
  mint(usernameCiphertext: string): Promise<MintAnswer>;
}

const parse = (body: Uint8Array): unknown => { try { return JSON.parse(Buffer.from(body).toString('utf8')) as unknown; } catch { return null; } };
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const exactly = (v: unknown, keys: readonly string[]): v is Record<string, unknown> => isObject(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));

export function httpsUsernameChange(send: Authed, auth: () => DeviceAuth | null): UsernameChangeClient {
  return Object.freeze({
    reserve: async (nickname: string): Promise<ChangeReservation> => {
      const a = auth();
      if (!a) return { kind: 'offline' };
      let answer: { status: number; body: Uint8Array };
      try { answer = await send('PUT', reservePath, a, JSON.stringify({ nickname })); } catch { return { kind: 'offline' }; }
      if (answer.status === 200) {
        const v = parse(answer.body);
        if (!exactly(v, ['username', 'reservationToken']) || typeof v.username !== 'string' || typeof v.reservationToken !== 'string') return { kind: 'offline' };
        return { kind: 'reserved', username: v.username, token: v.reservationToken };
      }
      return answer.status === 409 ? { kind: 'no-free-number' } : answer.status === 422 ? { kind: 'not-allowed' } : { kind: 'offline' };
    },
    confirm: async (token: string) => {
      const a = auth();
      if (!a) return 'offline' as const;
      let answer: { status: number; body: Uint8Array };
      try { answer = await send('PUT', confirmPath, a, JSON.stringify({ reservationToken: token })); } catch { return 'offline' as const; }
      return answer.status === 204 ? 'confirmed' as const : answer.status === 410 ? 'expired' as const : 'offline' as const;
    },
  });
}

export function httpsUsernameLink(send: Authed, auth: () => DeviceAuth | null): UsernameLinkClient {
  return Object.freeze({
    mint: async (usernameCiphertext: string): Promise<MintAnswer> => {
      const a = auth();
      if (!a) return { kind: 'offline' };
      let answer: { status: number; body: Uint8Array };
      try { answer = await send('POST', linkPath, a, JSON.stringify({ usernameCiphertext })); } catch { return { kind: 'offline' }; }
      if (answer.status === 200) {
        const v = parse(answer.body);
        return exactly(v, ['linkId']) && typeof v.linkId === 'string' && linkIdPattern.test(v.linkId) ? { kind: 'minted', linkId: v.linkId } : { kind: 'offline' };
      }
      return answer.status === 409 ? { kind: 'no-username' } : { kind: 'offline' };
    },
  });
}
