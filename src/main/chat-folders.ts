import { randomUUID } from 'node:crypto';
import { maxFolderMembers, maxFolders, type Folder, type FolderSync } from './account-sync-codec.js';
import { accountView, readAccountState } from './account-sync-reducers.js';
import type { EmitResult } from './account-sync.js';
import type { ChatMember } from './chats.js';
import { isLowerUuid } from './sync-codec.js';
import type { SyncStore } from './sync.js';

/**
 * Chat folders (MSGR-13.4-DESKTOP), main process only. The folder list is ACCOUNT state: it is never stored by this module.
 * It is the converged msgr-linked-account-state-v1 folderSync value (account-sync-reducers.ts accountView().folders: the
 * whole ordered list, last-writer-wins on the one `folders` key of profile/account-state, so the phone's and this
 * computer's edits converge on every device). Every change made here (create, rename, reorder, delete, move a chat):
 *   - builds the NEW WHOLE ordered list from the converged one, inside the codec's limits (maxFolders folders, a trimmed
 *     non-blank name of at most maxFolderName characters, unique case-insensitively, at most maxFolderMembers members of
 *     each kind, lowercase-uuid ids from randomUUID); anything outside them is refused whole (throws) and nothing is sent;
 *   - hands it to account-sync.ts emit() as ONE folderSync at max(now, stored timestamp + 1), so a phone clock ahead of
 *     ours can never make our own change a no-op; emit applies it locally first through the production reducer (persisted)
 *     and then seals one own-aci outbox entry to every other own device (offline: retained and re-sent on reconnect).
 * A folder names its chats by identity, as the producer does: a direct chat by its peer aci, a group chat by its groupId,
 * Note to Self by this account's own aci. The renderer only ever holds the chat list's opaque row refs: move() resolves a
 * row ref to that identity HERE (chats.ts members(), only rows the chat list shows now), and tabs() maps each folder back
 * to the row refs it holds. "Move to folder" puts a chat in exactly that folder (out of every other); null takes it out of
 * all of them. The two fixed tabs, All (every listed row, first) and Unread (rows with an unread count or a mention, last),
 * are not folders: nothing here can rename, reorder, delete or fill them, and deleting a folder never removes a chat from
 * All. Unlinked or a closed store: no tabs' rows and every write answers false. An off-schema account state refuses
 * every write and lists no user folder. Writes are serialized. Nothing here logs (a folder name is content).
 * MSGR-13.5-DESKTOP Undo: a delete that landed keeps ONE pending-undo slot in this process's memory only (never stored,
 * never sent): the deleted folder exactly as it was (id, name, memberAcis, memberGroupIds), its index and when it was
 * deleted on the injected clock (when the delete is applied locally, before the own-device send: MSGR-11.98-DESKTOP), bound
 * to the store it was deleted from. undo() restores it while now is in [deletedAt,
 * deletedAt + undoWindowMs) through the SAME write path (one folderSync at max(now, stored + 1), applied locally first): at
 * its old index (or last, if the list has since shrunk). After the window, with no delete, after another store (unlink,
 * relaunch) or once used, it answers false and sends nothing; the slot is cleared by every undo() and replaced by the next
 * delete (only the latest delete is undoable). A restore the converged list no longer admits (a phone edit meanwhile added
 * a folder of that name or id, or reached the folder limit) is refused whole (throws), never partially applied.
 */
export const maxFolderName = 256;
/** How long a deleted folder can be restored (ms, the injected clock): the story's five seconds. */
export const undoWindowMs = 5000;
export type FolderTab = Readonly<{ kind: 'all' | 'user' | 'unread'; id: string; name: string; rows: readonly string[] }>;
export interface ChatFoldersPorts {
  /** The open device store, or null (closed, wiping). */
  store(): Pick<SyncStore, 'get'> | null;
  linked(): boolean;
  /** This account's aci (Note to Self's folder identity), or null when unlinked. */
  ownAci(): string | null;
  /** The chat list's rows with their folder identity (chats.ts members()). */
  members(): readonly ChatMember[];
  /** account-sync.ts emit(): local apply first, then one sealed own-device send. */
  emit(event: FolderSync): Promise<EmitResult>;
  now(): number;
}
export interface ChatFolders {
  linked(): boolean;
  /** The converged user folders in order; [] when there are none, unlinked or the account state is unreadable. */
  folders(): readonly Folder[];
  /** All, the user folders in order, Unread; each with the row refs it shows (chat list order). MSGR-11.77-DESKTOP: membership
   * is one Set per folder per call, and the folder list is the snapshot's cached one (convergedFolders). */
  tabs(): readonly FolderTab[];
  /** The new folder's id; null when unlinked or the store is closed. Throws on a refused name or the folder limit. */
  create(name: string): Promise<string | null>;
  rename(id: string, name: string): Promise<boolean>;
  /** `ids` must be exactly the current folders' ids in their new order. */
  reorder(ids: readonly string[]): Promise<boolean>;
  remove(id: string): Promise<boolean>;
  /** Restores the latest deleted folder within undoWindowMs of its delete; false when there is none to restore. */
  undo(): Promise<boolean>;
  /** Puts the listed chat `rowRef` in folder `id` only, or (null) in none. */
  move(rowRef: string, id: string | null): Promise<boolean>;
  settled(): Promise<void>;
}

const refused = () => new Error('folder change refused');
/** The name a folder is stored under: trimmed, non-blank, bounded; null when refused. */
export function folderName(name: unknown): string | null {
  if (typeof name !== 'string') return null;
  const trimmed = name.trim();
  return trimmed.length > 0 && trimmed.length <= maxFolderName ? trimmed : null;
}
const uniqueNames = (list: readonly Folder[]) => new Set(list.map((f) => f.name.toLowerCase())).size === list.length;
/** A chat's folder identity: a group by `g:`, a peer or this account (Note to Self) by `a:`. */
const identity = (m: ChatMember, own: string | null) => (m.groupId !== null ? `g:${m.groupId}` : m.aci !== null ? `a:${m.aci}`
  : m.row.kind === 'noteToSelf' && own !== null ? `a:${own}` : null);
const holds = (f: Folder, key: string) => (key.startsWith('g:') ? f.memberGroupIds.includes(key.slice(2)) : f.memberAcis.includes(key.slice(2)));
/** MSGR-11.77-DESKTOP: a folder's members as ONE identity Set (`a:` / `g:` keys, as identity() writes them), for tabs(). */
const memberKeys = (f: Folder): ReadonlySet<string> => new Set([...f.memberAcis.map((x) => `a:${x}`), ...f.memberGroupIds.map((x) => `g:${x}`)]);
/**
 * MSGR-11.77-DESKTOP: the converged folder list of ONE account-state snapshot, built once. readAccountState hands back the
 * same frozen snapshot until the account-state record changes (any write, ours or the phone's, or another store), so the
 * renderer's 1 s chats.folders poll reads this instead of rebuilding the whole accountView. Deep-frozen: every read shares it.
 */
const snapshotFolders = new WeakMap<object, readonly Folder[]>();
const freezeFolder = (f: Folder): Folder => Object.freeze({ ...f, memberAcis: Object.freeze([...f.memberAcis]), memberGroupIds: Object.freeze([...f.memberGroupIds]) });
function convergedFolders(s: Pick<SyncStore, 'get'>): readonly Folder[] {
  const state = readAccountState(s);
  let list = snapshotFolders.get(state);
  if (list === undefined) { list = Object.freeze((accountView(s).folders ?? []).map(freezeFolder)); snapshotFolders.set(state, list); }
  return list;
}

export function createChatFolders(ports: ChatFoldersPorts): ChatFolders {
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = queue.then(work); queue = next.catch(() => undefined); return next; };
  const store = () => (ports.linked() ? ports.store() : null);
  const members = (): readonly ChatMember[] => { try { return ports.members(); } catch { return []; } };
  const own = () => { try { const aci = ports.ownAci(); return isLowerUuid(aci) ? aci : null; } catch { return null; } };
  const list = (): readonly Folder[] => { try { const s = store(); return s ? convergedFolders(s) : []; } catch { return []; } };
  /** The converged list and its timestamp for a write; null when unlinked/closed; throws on an unreadable account state. */
  const current = (): { folders: readonly Folder[]; at: number } | null => {
    const s = store();
    if (!s) return null;
    return { folders: accountView(s).folders ?? [], at: readAccountState(s).versions.folders?.[0] ?? 0 };
  };
  /** Validates and emits the whole new list; true once applied here (sent or retained for a later send), then `landed`. */
  const apply = async (edit: (folders: readonly Folder[]) => readonly Folder[] | null, landed?: () => void) => {
    const was = current();
    if (!was) return false;
    const next = edit(was.folders);
    if (next === null) return true; // nothing to change
    if (next.length > maxFolders || !uniqueNames(next) || !next.every((f) => isLowerUuid(f.id) && folderName(f.name) === f.name
      && f.memberAcis.length <= maxFolderMembers && f.memberGroupIds.length <= maxFolderMembers)) throw refused();
    const outcome = await ports.emit({ v: 1, kind: 'folderSync', timestamp: Math.max(ports.now(), was.at + 1), folders: next });
    if (outcome === 'refused') throw refused();
    if (outcome === 'unlinked') return false;
    landed?.();
    return true;
  };
  const write = (edit: (folders: readonly Folder[]) => readonly Folder[] | null, landed?: () => void) => serial(() => apply(edit, landed));
  /** MSGR-13.5-DESKTOP: the latest landed delete, in memory only (see above). */
  let pending: { folder: Folder; index: number; at: number; store: object } | null = null;
  const find = (folders: readonly Folder[], id: string) => { const f = folders.find((x) => x.id === id); if (!f) throw refused(); return f; };
  return Object.freeze({
    linked: () => { try { return ports.linked(); } catch { return false; } },
    folders: () => Object.freeze(list()),
    tabs: () => {
      const rows = store() ? members() : [], me = own();
      const keyed = rows.map((m) => ({ ref: m.row.ref, key: identity(m, me), unread: m.row.unreadCount > 0 || m.row.mentioned }));
      return Object.freeze([
        Object.freeze({ kind: 'all' as const, id: '', name: '', rows: Object.freeze(keyed.map((r) => r.ref)) }),
        ...list().map((f) => { const held = memberKeys(f); return Object.freeze({ kind: 'user' as const, id: f.id, name: f.name,
          rows: Object.freeze(keyed.filter((r) => r.key !== null && held.has(r.key)).map((r) => r.ref)) }); }),
        Object.freeze({ kind: 'unread' as const, id: '', name: '', rows: Object.freeze(keyed.filter((r) => r.unread).map((r) => r.ref)) }),
      ]);
    },
    create: async (name: string) => {
      const clean = folderName(name);
      if (clean === null) throw refused();
      const id = randomUUID();
      return (await write((folders) => [...folders, { id, name: clean, memberAcis: [], memberGroupIds: [] }])) ? id : null;
    },
    rename: (id: string, name: string) => {
      const clean = folderName(name);
      if (clean === null) return Promise.reject(refused());
      return write((folders) => (find(folders, id).name === clean ? null : folders.map((f) => (f.id === id ? { ...f, name: clean } : f))));
    },
    reorder: (ids: readonly string[]) => write((folders) => {
      if (!Array.isArray(ids) || ids.length !== folders.length || new Set(ids).size !== ids.length) throw refused();
      const next = ids.map((id) => find(folders, id));
      return next.every((f, i) => f === folders[i]) ? null : next;
    }),
    remove: (id: string) => {
      let taken: typeof pending = null;
      return write((folders) => {
        const folder = find(folders, id), from = store();
        // A copy, so nothing that later reads or changes the converged list can reach the folder held for Undo. Stamped here,
        // right before emit applies the delete locally (MSGR-11.98-DESKTOP), so the send's latency never extends the window.
        if (from) taken = { folder: { ...folder, memberAcis: [...folder.memberAcis], memberGroupIds: [...folder.memberGroupIds] }, index: folders.indexOf(folder), at: ports.now(), store: from };
        return folders.filter((f) => f.id !== id);
      }, () => { if (taken) pending = taken; });
    },
    undo: () => serial(async () => {
      const slot = pending, now = ports.now();
      pending = null;
      if (slot === null || slot.store !== store() || now < slot.at || now >= slot.at + undoWindowMs) return false;
      return apply((folders) => {
        if (folders.some((f) => f.id === slot.folder.id)) throw refused();
        const at = Math.min(slot.index, folders.length);
        return [...folders.slice(0, at), slot.folder, ...folders.slice(at)];
      });
    }),
    move: (rowRef: string, id: string | null) => write((folders) => {
      // Re-derived here, never trusted from the relay: only a row the chat list shows now, only an existing folder.
      const m = members().find((x) => x.row.ref === rowRef), key = m ? identity(m, own()) : null;
      if (key === null || (id !== null && !folders.some((f) => f.id === id))) throw refused();
      const value = key.slice(2), group = key.startsWith('g:');
      const next = folders.map((f) => {
        const want = f.id === id, has = holds(f, key);
        if (want === has) return f;
        const field = group ? 'memberGroupIds' : 'memberAcis', held = f[field];
        return { ...f, [field]: want ? [...held, value] : held.filter((x) => x !== value) };
      });
      return next.every((f, i) => f === folders[i]) ? null : next;
    }),
    settled: async () => { await queue.catch(() => undefined); },
  });
}
