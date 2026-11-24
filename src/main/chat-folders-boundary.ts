import { createHmac, randomBytes } from 'node:crypto';
import type { ChatFolders, FolderTab } from './chat-folders.js';
import { maxListedChats } from './chats-boundary.js';
import type { CapabilityContract, CapabilityHandlersFor } from './security.js';

/**
 * The chat folder capabilities (MSGR-13.4-DESKTOP), reached only through dispatchCapability(). A folder crosses as an
 * opaque per-launch `ref` (an HMAC of its id under a key that never leaves this process and changes every launch: never the
 * synced folder id), its name, and the chat list's opaque row refs it holds; the fixed tabs are the refs `all` and
 * `unread`, which no write accepts. No aci, groupId, conversation id, number, hash or key crosses.
 *   - chats.folders {}: linked, how many tabs (All, the user folders in order, Unread) and a `revision` that changes whenever
 *     any tab's name, order or rows change (the renderer refetches only then);
 *   - chats.folder {index}: one tab of that snapshot: ref, kind (all | user | unread), name ('' for the fixed tabs, which
 *     the renderer labels), how many chats it shows and their row refs space-joined in chat list order ('' for All, which is
 *     every row); found: false outside it;
 *   - chats.folderCreate {name} / chats.folderRename {ref, name} / chats.folderReorder {refs: every folder ref, space-joined,
 *     in the new order} / chats.folderDelete {ref} / chats.folderMove {rowRef, folderRef ('' = out of every folder)}: the
 *     writes. Each relayed ref is re-derived against the live folders and rows (chat-folders.ts) and anything unknown,
 *     fixed, duplicated or off-limits refuses the WHOLE write (the dispatcher answers `capability refused`); `done` is
 *     false when unlinked or the store is closed. Each applies locally first, then syncs to the account's other devices.
 *   - chats.folderUndo {} (MSGR-13.5-DESKTOP): restores the folder the latest chats.folderDelete removed, if that delete is
 *     still within chat-folders.ts undoWindowMs on the main process's clock (the ONLY authority: the renderer's toast timer
 *     is cosmetic). It takes nothing: the folder held for Undo never crosses, and nothing the renderer sends can name a
 *     different one. `done` false = nothing to restore (expired, already used, never deleted, unlinked); a restore the
 *     converged list no longer admits refuses the whole call. The restored folder has its old id, so its ref is the same.
 */
export const fixedRefs = Object.freeze({ all: 'all', unread: 'unread' } as const);
type FolderView = CapabilityContract['chats.folder']['response'];
const missing: FolderView = Object.freeze({ schemaVersion: 1, found: false, ref: '', kind: '', name: '', chats: 0, rows: '' });
/** 32-bit FNV-1a: a change detector over what the tabs show, not a secret. */
const fnv = (text: string) => { let h = 0x811c9dc5; for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0; return h; };
const isRef = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const refused = () => new Error('folder change refused');

type Handled = 'chats.folders' | 'chats.folder' | 'chats.folderCreate' | 'chats.folderRename' | 'chats.folderReorder' | 'chats.folderDelete' | 'chats.folderMove'
  | 'chats.folderUndo';
export function chatFoldersBoundary(folders: () => ChatFolders): CapabilityHandlersFor<Handled> {
  /** The per-launch folder-ref key: in memory only, never stored, logged or sent. */
  const key = randomBytes(32);
  const refOf = (id: string) => createHmac('sha256', key).update(`msgr-folder-ref/1\0${id}`, 'utf8').digest('hex').slice(0, 32);
  let snapshot: readonly FolderView[] = [];
  const viewOf = (t: FolderTab): FolderView => {
    const rows = t.rows.slice(0, maxListedChats);
    return { schemaVersion: 1, found: true, ref: t.kind === 'user' ? refOf(t.id) : fixedRefs[t.kind], kind: t.kind, name: t.name,
      chats: rows.length, rows: t.kind === 'all' ? '' : rows.join(' ') };
  };
  /**
   * A relayed USER folder ref -> its live id; a fixed, unknown or malformed ref refuses the write. MSGR-11.77-DESKTOP: one
   * resolver per handler call: its first well-formed ref reads the live folders ONCE and computes each folder's ref ONCE,
   * and every ref of that call (chats.folderReorder relays all of them) is looked up there.
   */
  const resolver = () => {
    let live: ReadonlyMap<string, string> | null = null;
    return (ref: unknown) => {
      if (!isRef(ref)) throw refused();
      live ??= new Map(folders().folders().map((x) => [refOf(x.id), x.id] as const));
      const id = live.get(ref);
      if (id === undefined) throw refused();
      return id;
    };
  };
  const idOf = (ref: unknown) => resolver()(ref);
  const done = async (work: Promise<boolean>) => { const ok = await work; snapshot = []; return { schemaVersion: 1, done: ok }; };
  return Object.freeze({
    'chats.folders': () => {
      const f = folders(), linked = f.linked();
      snapshot = linked ? f.tabs().map(viewOf) : [];
      return { schemaVersion: 1, linked, tabs: snapshot.length, revision: fnv(JSON.stringify(snapshot)) };
    },
    'chats.folder': ({ index }: { index: number }) => (Number.isInteger(index) && index >= 0 ? snapshot[index] : undefined) ?? missing,
    'chats.folderCreate': async ({ name }: { name: string }) => {
      const id = await folders().create(name);
      snapshot = [];
      return { schemaVersion: 1, done: id !== null, ref: id === null ? '' : refOf(id) };
    },
    'chats.folderRename': ({ ref, name }: { ref: string; name: string }) => done(folders().rename(idOf(ref), name)),
    'chats.folderReorder': ({ refs }: { refs: string }) => done(folders().reorder(refs === '' ? [] : refs.split(' ').map(resolver()))),
    'chats.folderDelete': ({ ref }: { ref: string }) => done(folders().remove(idOf(ref))),
    'chats.folderMove': ({ rowRef, folderRef }: { rowRef: string; folderRef: string }) => {
      if (!isRef(rowRef)) throw refused();
      return done(folders().move(rowRef, folderRef === '' ? null : idOf(folderRef)));
    },
    'chats.folderUndo': () => done(folders().undo()),
  });
}
