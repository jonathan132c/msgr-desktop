import type { httpsAuthed } from './unlink-ports.js';
import type { DeviceAuth } from './unlink.js';

/**
 * The production block-list client (MSGR-15.7-DESKTOP), main process only; the renderer keeps connect-src 'none'. It speaks
 * msgr-server's MSGR-2.5 block routes over unlink-ports httpsAuthed (https only, the validated dist/server-config.json origin,
 * this device's Basic auth, bounded body, no redirects). Route facts are TRANSCRIBED from msgr-server
 * src/accounts/block-routes.ts (no published producer contract record exists; contracts/msgr-15-7-desktop.yaml says so):
 *   - PUT /v1/accounts/blocks/<aci> (no body) -> 204 blocked (idempotent) | 409 BLOCK_LIMIT_REACHED (MAX_BLOCKS 1024) -> limit;
 *   - DELETE /v1/accounts/blocks/<aci> (no body) -> 204 unblocked (idempotent);
 *   - anything else (400 self-block, 401, 426, 429, 5xx, a refused or failed request, no credentials) -> offline.
 * The blocker is always the authenticated account (never a body field). The aci leaves only as the route's path segment, as
 * msgr-ios MsgrClient.block / unblock send it; nothing here logs. GET /v1/accounts/blocks (iOS's launch reconcile) is not
 * called: a named gap of this ticket.
 */
type Authed = ReturnType<typeof httpsAuthed>;
export const blocksPath = '/v1/accounts/blocks';
/** The answer bodies are empty (204) or the error envelope: a small bound. */
export const blocksResponseLimit = 4096;
export type BlockAnswer = 'done' | 'limit' | 'offline';
export interface ChatBlockClient {
  block(aci: string): Promise<BlockAnswer>;
  unblock(aci: string): Promise<BlockAnswer>;
}
const lowerUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function httpsChatBlocks(send: Authed, auth: () => DeviceAuth | null): ChatBlockClient {
  const call = async (method: 'PUT' | 'DELETE', aci: string): Promise<BlockAnswer> => {
    if (!lowerUuid.test(aci)) return 'offline';
    const a = auth();
    if (!a) return 'offline';
    let status: number;
    try { status = (await send(method, `${blocksPath}/${aci}`, a)).status; } catch { return 'offline'; }
    if (status === 204) return 'done';
    return method === 'PUT' && status === 409 ? 'limit' : 'offline';
  };
  return Object.freeze({ block: (aci: string) => call('PUT', aci), unblock: (aci: string) => call('DELETE', aci) });
}
