import { decodeTurnCredential, turnPath, type TurnCredential } from './call-codec.js';
import type { ChatMember } from './chats.js';
import type { httpsAuthed } from './unlink-ports.js';
import type { DeviceAuth } from './unlink.js';

/**
 * MSGR-15.9-DESKTOP: the production TURN credential client, main process only (the renderer keeps connect-src 'none'). It speaks
 * msgr-server's MSGR-8.1-SERVER GET /v1/calling/turn over unlink-ports httpsAuthed (https only, the validated
 * dist/server-config.json origin, this device's Basic auth, bounded body, no redirects): 200 = exactly
 * {username, password, uris, ttl} (call-codec.ts decodeTurnCredential), anything else (503 TURN unconfigured, 401, 429, a
 * refused or failed request, no credentials, an off-shape body) = null, which call.ts shows as the recoverable
 * relay-unavailable. A credential is cached until a minute before its ttl ends (iOS TurnCredentialCache's rule), never stored
 * and never logged: the password is a bearer credential until it expires.
 */
type Authed = ReturnType<typeof httpsAuthed>;
export const turnResponseLimit = 4096, turnRefreshMarginMs = 60_000;

export function httpsTurn(send: Authed, auth: () => DeviceAuth | null, now: () => number): () => Promise<TurnCredential | null> {
  // The cache belongs to the device credentials it was fetched with: an unlink and relink (a new device id and password)
  // never reuses the old link's credential, even when no call was attempted while unlinked.
  let cached: { value: TurnCredential; until: number; username: string; password: string } | null = null;
  return async () => {
    const a = auth();
    if (!a) { cached = null; return null; } // unlinked: a credential of the old link is never reused
    if (cached && (cached.username !== a.username || cached.password !== a.password)) cached = null;
    if (cached && now() < cached.until) return cached.value;
    let answer: { status: number; body: Uint8Array };
    try { answer = await send('GET', turnPath, a); } catch { return null; }
    const value = answer.status === 200 ? decodeTurnCredential(answer.body) : null;
    cached = value ? { value, until: now() + value.ttl * 1000 - turnRefreshMarginMs, username: a.username, password: a.password } : null;
    return value;
  };
}

/** The call's chat eligibility over the chat list (main.ts: chats.ts members() + the messages-policy.ts block rule, fail closed). */
export function callPeers(members: () => readonly ChatMember[], blocked: (aci: string) => boolean) {
  // The matching direct member first, then the block rule for that one alone (each check re-reads the synced snapshot).
  const direct = (match: (m: ChatMember) => boolean) => {
    try {
      const m = members().find((c) => c.row.kind === 'direct' && c.aci !== null && match(c));
      return m && m.aci !== null && !blocked(m.aci) ? m : null;
    } catch { return null; }
  };
  return Object.freeze({
    peer: (rowRef: string) => direct((m) => m.row.ref === rowRef)?.aci ?? null,
    refOf: (aci: string) => direct((m) => m.aci === aci)?.row.ref ?? null,
  });
}
