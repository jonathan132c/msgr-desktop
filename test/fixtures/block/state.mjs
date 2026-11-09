// TEST BUILD ONLY (MSGR-15.7-DESKTOP): the Block / Unblock service and boundary composed exactly as main.ts composes them
// (chat-block.ts over the production block-list client chat-block-ports.ts httpsChatBlocks, the chat list's members() /
// pending() and the account sync's emit), beside the MSGR-15.8-DESKTOP Report and MSGR-13.6-DESKTOP request services
// (fixtures/report/state.mjs over fixtures/account-sync/harness.mjs: real encrypted store, real libsignal phone, the real
// outbox / delivery session, initial sync, account sync, on-device history and chat list). FAKES: only the harness's network
// edge, where this fixture adds msgr-server's MSGR-2.5 block routes (transcribed from msgr-server src/accounts/block-routes.ts:
// PUT /v1/accounts/blocks/<aci> -> 204 or 409 BLOCK_LIMIT_REACHED, DELETE -> 204; `server.mode` 'limit' answers the PUT 409,
// 'down' answers 503 to both, as an unreachable / failing relay reads to the client), and the clock. Every request still goes
// through the harness's one recorded edge (h.requests). Every wait is on a production settled() signal, bounded and named.
import { createChatBlock } from '../../../dist/main/chat-block.js';
import { chatBlockBoundary } from '../../../dist/main/chat-block-boundary.js';
import { blocksPath, httpsChatBlocks } from '../../../dist/main/chat-block-ports.js';
import { createChatFolders } from '../../../dist/main/chat-folders.js';
import { chatFoldersBoundary } from '../../../dist/main/chat-folders-boundary.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import { pairedHarness } from '../account-sync/harness.mjs';
import { composeReport, entrypoint, requestsSnapshot } from '../report/state.mjs';

export { blockDoc, cara, dora, groupId, markers, refs, requestsSnapshot, seedRequest } from '../report/state.mjs';
const bytes = (s) => new Uint8Array(Buffer.from(s, 'utf8'));

/**
 * Adds the MSGR-2.5 block routes to harness `h`'s network edge (chained before any route it already answers) and returns the
 * fake server's state: `blocked` (the server's block list), `mode` ('ok' | 'limit' | 'down') and `calls` ([method, aci]).
 */
export function blockServer(h) {
  const server = { blocked: new Set(), mode: 'ok', calls: [] };
  const previous = h.hooks.route;
  h.hooks.route = (method, path, body) => {
    const m = path.startsWith(`${blocksPath}/`) && (method === 'PUT' || method === 'DELETE') ? path.slice(blocksPath.length + 1) : null;
    if (m === null) return previous?.(method, path, body) ?? null;
    server.calls.push([method, m]);
    if (server.mode === 'down') return { status: 503, body: bytes('{"error":{"code":"UNAVAILABLE"}}') };
    if (method === 'PUT' && server.mode === 'limit' && !server.blocked.has(m)) return { status: 409, body: bytes('{"error":{"code":"BLOCK_LIMIT_REACHED"}}') };
    if (method === 'PUT') server.blocked.add(m); else server.blocked.delete(m);
    return { status: 204, body: new Uint8Array() };
  };
  return server;
}

/** The production client over the harness's edge with this computer's device auth (the username the edge records). */
export const blockClient = (h) => httpsChatBlocks(h.http, () => ({ username: `${h.ctx.aci}.${h.ctx.deviceId}`, password: 'device-password' }));

/** The production Block service alone, composed as main.ts composes it over any account-sync harness `h` (the message suites). */
export function blockService(h, { link = { linked: true }, client = blockClient(h) } = {}) {
  return createChatBlock({ store: () => h.store(), linked: () => link.linked, members: () => h.chats.members(), pending: () => h.chats.pending(),
    client: () => client, emit: (event) => h.account.emit(event), now: () => h.clock.now });
}

/** Composes request + report + block services and boundaries over harness `h` (`client: null` = an unconfigured build). */
export function composeBlock(h, options = {}) {
  const r = composeReport(h);
  const server = blockServer(h);
  const block = blockService(h, { link: r.link, client: options.client === null ? null : blockClient(h) });
  // The chat folders as main.ts composes them, so the renderer's row menu (folders.js) runs linked over this fixture.
  const folders = createChatFolders({ store: () => h.store(), linked: () => r.link.linked, ownAci: () => h.ctx.aci, members: () => h.chats.members(),
    emit: (event) => h.account.emit(event), now: () => h.clock.now });
  const handlers = Object.freeze({ ...r.handlers, ...chatFoldersBoundary(() => folders), ...chatBlockBoundary(() => block) });
  const call = async (channel, payload = {}, senderUrl = entrypoint) => {
    const answer = await dispatchCapability(handlers, { senderUrl, entrypoint, channel, payload });
    r.responses.push(JSON.stringify(answer));
    return answer;
  };
  const settled = async (name = 'block synced') => { await block.settled(); await r.settled(name); };
  /** The converged block:<aci> version, or undefined. */
  const key = (aci) => h.store().get('profile', 'account-state')?.versions?.[`block:${aci}`];
  return { ...r, block, server, handlers, call, settled, key };
}

/** Linked, the vector applied, then the newer snapshot with three requests (Cara, Dora, the group); the phone read everything. */
export async function blockFixture(options) {
  const h = await pairedHarness();
  try {
    const f = composeBlock(h, options);
    await f.snapshot(requestsSnapshot());
    await h.phoneReads();
    return { ...f, cleanup: () => h.cleanup() };
  } catch (error) { await h.cleanup(); throw error; }
}
