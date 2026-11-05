import type { Reservation, UsernameClient } from './onboarding.js';
import type { httpsAuthed } from './unlink-ports.js';
import type { DeviceAuth } from './unlink.js';

/**
 * Production username client of onboarding (MSGR-12.13-DESKTOP), main process only; the renderer keeps connect-src 'none'.
 * It speaks msgr-server's MSGR-2.1 username routes (src/accounts/username-routes.ts) over unlink-ports httpsAuthed (https
 * only, the validated dist/server-config.json origin, this device's Basic auth, bounded body, no redirects):
 *   - PUT /v1/accounts/username/reserve {nickname}: 200 {username, reservationToken} (the server picked a free two-digit
 *     discriminator and holds it for this account) -> reserved; 409 DISCRIMINATORS_EXHAUSTED or 422 NICKNAME_RESERVED ->
 *     unavailable; 422 INVALID_NICKNAME -> invalid; anything else (incl. a body off that exact shape) -> offline;
 *   - PUT /v1/accounts/username/confirm {reservationToken}: 204 -> confirmed; 410 RESERVATION_EXPIRED -> expired; else offline.
 * The account the name is claimed for is the one this computer is linked to (device auth); nothing registers an account.
 * The token never leaves the main process; nothing is logged.
 */
type Authed = ReturnType<typeof httpsAuthed>;
export const reservePath = '/v1/accounts/username/reserve', confirmPath = '/v1/accounts/username/confirm';
export const usernameResponseLimit = 4096;

const parse = (body: Uint8Array): unknown => { try { return JSON.parse(Buffer.from(body).toString('utf8')) as unknown; } catch { return null; } };
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const errorCode = (body: Uint8Array): unknown => { const v = parse(body); return isObject(v) && isObject(v.error) ? v.error.code : undefined; };

export function httpsUsernames(send: Authed, auth: () => DeviceAuth | null): UsernameClient {
  return Object.freeze({
    reserve: async (nickname: string): Promise<Reservation> => {
      const a = auth();
      if (!a) return { kind: 'offline' };
      let answer: { status: number; body: Uint8Array };
      try { answer = await send('PUT', reservePath, a, JSON.stringify({ nickname })); } catch { return { kind: 'offline' }; }
      if (answer.status === 200) {
        const v = parse(answer.body);
        if (!isObject(v) || Object.keys(v).length !== 2 || typeof v.username !== 'string' || typeof v.reservationToken !== 'string') return { kind: 'offline' };
        return { kind: 'reserved', username: v.username, token: v.reservationToken };
      }
      if (answer.status === 409) return { kind: 'unavailable' };
      if (answer.status === 422) { const code = errorCode(answer.body); return code === 'INVALID_NICKNAME' ? { kind: 'invalid' } : code === 'NICKNAME_RESERVED' ? { kind: 'unavailable' } : { kind: 'offline' }; }
      return { kind: 'offline' };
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
