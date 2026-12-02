import type { PickedFile, SignedTransfer } from './attachment-ports.js';
import { maxImageBytes } from './attachment-thumbs.js';
import type { LinkedDeviceContext } from './identity-adapter.js';
import type { MediaDecoder } from './media-decoder.js';
import type { ProfileDisplay } from './profile.js';
import { ProfileCipherError, type profileCodec } from './profile-codec.js';
import { avatarKeyFor, type ProfileRelay } from './profile-edit-ports.js';
import type { SyncStore } from './sync.js';

/**
 * Editing and publishing this account's own encrypted profile (MSGR-15.1-DESKTOP): the ONLY executable owner of publishing.
 * The wire is the phones' profile-cipher-v1 (producer MSGR-2.9-IOS, the iOS repo's docs/profile-cipher.md normative): every
 * field is sealed ONLY by the shared profile-codec.ts (the resolve-and-display piece's codec, MSGR-15.18-DESKTOP); this file
 * holds no crypto and adds no validation of its own (the codec alone refuses an empty / NUL / > 128-byte name, a > 512-byte
 * about and a > 1,048,576-byte sealed avatar), so a codec refusal is ONE `refused` answer, nothing is uploaded or PUT and the
 * previous profile stays (never truncated).
 *   - pickPicture(): the main-process OS picker's file is read here (never the renderer's), bounded by maxImageBytes, and
 *     handed to the ISOLATED media worker (media-decoder.ts prepare: valid image check + metadata strip); only a sanitized
 *     JPEG is kept (in memory, one slot, bound to its store), since the wire avatar is "the JPEG sealed once" and the resolve
 *     path refuses any other format. Not an image / malformed = `refused`; PNG / GIF = `unsupported` (no re-encoder).
 *   - save(): seal name + about (+ the picked JPEG), then, with a new picture, POST upload-url (the sealed length) and the
 *     presigned PUT of the sealed avatar's RAW bytes; then PUT /v1/profile {nameCiphertext, aboutCiphertext, avatarKey?}. The
 *     server REMOVES the avatar when avatarKey is omitted, so `keep` re-sends the key this computer published; a profile
 *     whose avatar was set elsewhere (key unknown here) answers `picture` instead of silently deleting it (choose it again or
 *     remove it). A failed upload-url / presigned PUT is `upload`, distinct from a codec refusal; a 400 is `rejected`; no
 *     answer is `offline`; each publishes nothing further and keeps the previous profile.
 *   - after a 204: ONE sealed inbox/profile-edit msgr-profile-edit/1 record {format, name, about, avatarKey, publishedAt} in
 *     the encrypted device store (off-schema fails closed and is never overwritten; wiped with the store), then the refresh
 *     goes ONLY through the resolve piece's own-profile path (ports.refreshOwn = profile.ts refreshOwn): no second refresh.
 * The profile key and every plaintext / sealed buffer is zeroed on every path. Nothing logs.
 */
const format = 'msgr-profile-edit/1';
export const editRecordId = 'profile-edit';
export type PictureChoice = 'keep' | 'new' | 'remove';
export type EditView = Readonly<{ state: 'ready' | 'unavailable'; name: string; about: string; picture: 'none' | 'set' | 'unknown' | 'picked' }>;
export type PickState = 'picked' | 'none' | 'refused' | 'unsupported' | 'failed' | 'unavailable';
export type SaveState = 'saved' | 'refused' | 'picture' | 'upload' | 'rejected' | 'offline' | 'failed' | 'unavailable';
type EditRecord = Readonly<{ format: typeof format; name: string; about: string; avatarKey: string | null; publishedAt: number }>;
type Ready = { store: SyncStore; ctx: Extract<LinkedDeviceContext, { state: 'ready-for-initial-sync' }> };

export interface ProfileEditPorts {
  store(): SyncStore | null;
  context(): LinkedDeviceContext;
  codec: Pick<typeof profileCodec, 'sealText' | 'sealAvatar'>;
  media: Pick<MediaDecoder, 'prepare'>;
  /** The main-process OS open dialog: one path, or null when cancelled. */
  pick(): Promise<string | null>;
  read(path: string): Promise<PickedFile | null>;
  relay(): ProfileRelay | null;
  transfer: Pick<SignedTransfer, 'put'>;
  /** profile.ts refreshOwn: the resolve-and-display piece's own-profile path, the ONE refresh. */
  refreshOwn(): Promise<unknown>;
  /** profile.ts display: the resolved own profile, the prefill when this computer never published. */
  display(aci: string): ProfileDisplay | null;
  now(): number;
}

const object = (v: unknown): v is { [key: string]: unknown } => typeof v === 'object' && v !== null && !Array.isArray(v);
const closed = (v: { [key: string]: unknown }, keys: readonly string[]) => Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const text = (v: unknown, max: number): v is string => typeof v === 'string' && Buffer.byteLength(v) <= max && !v.includes('\0');

/** The own-edit record, null when absent; throws when off-schema (fail closed, never overwritten). */
export function readEditRecord(store: Pick<SyncStore, 'get'>, aci: string): EditRecord | null {
  const raw = store.get('inbox', editRecordId);
  if (raw === undefined || raw === null) return null;
  if (object(raw) && closed(raw, ['format', 'name', 'about', 'avatarKey', 'publishedAt']) && raw.format === format
    && text(raw.name, 128) && raw.name !== '' && text(raw.about, 512)
    && (raw.avatarKey === null || (typeof raw.avatarKey === 'string' && avatarKeyFor(aci).test(raw.avatarKey)))
    && Number.isSafeInteger(raw.publishedAt) && Number(raw.publishedAt) >= 0) return raw as EditRecord;
  throw new Error('profile edit unavailable');
}

async function readWhole(file: PickedFile): Promise<Buffer | null> {
  if (file.size < 1 || file.size > maxImageBytes) return null;
  const whole = Buffer.alloc(file.size);
  let at = 0;
  try {
    for await (const chunk of file.chunks()) {
      if (at + chunk.length > whole.length) { whole.fill(0); return null; }
      chunk.copy(whole, at); at += chunk.length;
    }
  } catch { whole.fill(0); return null; }
  if (at !== whole.length) { whole.fill(0); return null; }
  return whole;
}

export function createProfileEdit(ports: ProfileEditPorts) {
  let picked: { store: SyncStore; jpeg: Buffer } | null = null, stopped = false;
  let writes: Promise<unknown> = Promise.resolve();
  const drop = () => { picked?.jpeg.fill(0); picked = null; };
  function ready(): Ready | null {
    if (stopped) return null;
    const store = ports.store(), ctx = ports.context();
    return store && ctx.state === 'ready-for-initial-sync' ? { store, ctx } : null;
  }
  const current = (r: Ready) => { const now = ready(); return now?.store === r.store && now.ctx.aci === r.ctx.aci; };
  function serial<T>(work: () => Promise<T>): Promise<T> {
    const result = writes.then(work);
    writes = result.then(() => undefined, () => undefined);
    return result;
  }

  async function publish(r: Ready, name: string, about: string, picture: PictureChoice): Promise<SaveState> {
    const previous = readEditRecord(r.store, r.ctx.aci), relay = ports.relay();
    if (!relay) return 'offline';
    if (picture === 'new' && picked?.store !== r.store) return 'picture';
    const key = r.ctx.profileKey();
    if (!key) return 'unavailable';
    let sealed: Buffer | null = null, nameCiphertext: string, aboutCiphertext: string;
    try {
      try {
        nameCiphertext = ports.codec.sealText(key, 'name', name);
        aboutCiphertext = ports.codec.sealText(key, 'about', about);
        if (picture === 'new' && picked) sealed = ports.codec.sealAvatar(key, picked.jpeg);
      } catch (error) {
        if (error instanceof ProfileCipherError) return 'refused';
        throw error;
      }
    } finally { key.fill(0); }
    try {
      let avatarKey: string | null = null;
      if (sealed) {
        const slot = await relay.uploadSlot(sealed.length);
        if (!slot) return 'upload';
        try { await ports.transfer.put(slot.uploadUrl, slot.uploadHeaders, sealed); } catch { return 'upload'; }
        avatarKey = slot.avatarKey;
      } else if (picture === 'keep') {
        avatarKey = previous?.avatarKey ?? null;
        if (avatarKey === null && ports.display(r.ctx.aci)?.avatar) return 'picture';
      }
      if (!current(r)) return 'unavailable';
      const answer = await relay.put({ nameCiphertext, aboutCiphertext, avatarKey });
      if (answer !== 'saved') return answer === 'refused' ? 'rejected' : 'offline';
      if (!current(r)) return 'unavailable';
      await r.store.put('inbox', editRecordId, { format, name, about, avatarKey, publishedAt: ports.now() });
      if (picture !== 'keep') drop();
      await ports.refreshOwn().catch(() => undefined);
      return 'saved';
    } finally { sealed?.fill(0); }
  }

  return Object.freeze({
    view(): EditView {
      const empty: EditView = { state: 'unavailable', name: '', about: '', picture: 'none' };
      const r = ready();
      if (!r) return empty;
      try {
        const record = readEditRecord(r.store, r.ctx.aci), shown = ports.display(r.ctx.aci);
        const picture = picked?.store === r.store ? 'picked' : record?.avatarKey ? 'set' : shown?.avatar ? 'unknown' : 'none';
        return { state: 'ready', name: shown?.name ?? record?.name ?? '', about: shown?.about ?? record?.about ?? '', picture };
      } catch { return empty; }
    },
    async pickPicture(): Promise<PickState> {
      const r = ready();
      if (!r) return 'unavailable';
      let path: string | null;
      try { path = await ports.pick(); } catch { return 'failed'; }
      if (path === null) return 'none';
      const file = await ports.read(path).catch(() => null);
      const raw = file ? await readWhole(file) : null;
      if (!raw) return 'refused';
      let result: Awaited<ReturnType<MediaDecoder['prepare']>>;
      try { result = await ports.media.prepare(raw); } catch { return 'failed'; } finally { raw.fill(0); }
      if (!result.ok) return 'refused';
      const jpeg = Buffer.from(result.bytes);
      if (result.bytes instanceof Uint8Array) result.bytes.fill(0);
      if (result.format !== 'jpeg') { jpeg.fill(0); return 'unsupported'; }
      if (!current(r)) { jpeg.fill(0); return 'unavailable'; }
      drop();
      picked = { store: r.store, jpeg };
      return 'picked';
    },
    save(name: string, about: string, picture: PictureChoice): Promise<SaveState> {
      return serial(async () => {
        const r = ready();
        if (!r) return 'unavailable';
        try { return await publish(r, name, about, picture); } catch { return 'failed'; }
      });
    },
    /** Drops the staged picture (zeroed) and waits for a running save; the wipe recomposes the service. */
    async stop(): Promise<void> {
      stopped = true; drop();
      await writes;
    },
  });
}

export type ProfileEdit = ReturnType<typeof createProfileEdit>;
