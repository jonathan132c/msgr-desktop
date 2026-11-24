import { decodeAccountDocument, type LinkedEvent } from './account-sync-codec.js';
import { numberPrivacyKey, readAccountState, type Version } from './account-sync-reducers.js';
import { hasHeldPrivacy, readAccountProgress, storeIdentity } from './account-sync.js';
import { readApplied, type SyncStore } from './sync.js';

type Settings = NonNullable<ReturnType<typeof readApplied>>['settings'];
type Setting = 'readReceipts' | 'typingIndicators' | 'numberVisibility' | 'findByNumber';
const pending = new WeakMap<object, Set<Readonly<{ setting: Setting; value: string }>>>();
/** Intents are keyed by the ONE underlying store, so a store view (account-sync.ts storeIdentity) reads the same intents. */
const storeKey = (store: object): object => (store as { [storeIdentity]?: object })[storeIdentity] ?? store;
/** A restrictive intent takes effect synchronously, including for a typing seal ALREADY waiting on the lane. Never opens a gate. */
export function restrictPrivacy(store: object, setting: Setting, value: string): () => void {
  const key = storeKey(store), intents = pending.get(key) ?? new Set(), intent = { setting, value };
  intents.add(intent); pending.set(key, intents);
  return () => { intents.delete(intent); if (intents.size === 0) pending.delete(key); };
}
/** Re-validate a stored LWW value with the production wire decoder; corrupt values never fall back to a more open snapshot. */
function document(version: Version, kind: 'privacySync' | 'numberPrivacySync'): LinkedEvent {
  const value: unknown = JSON.parse(version[1]);
  if (typeof value !== 'object' || value === null || Array.isArray(value)
    || ['v', 'kind', 'timestamp'].some((key) => Object.hasOwn(value, key))) throw new Error('privacy state refused');
  const event = decodeAccountDocument(Buffer.from(JSON.stringify({ ...value, v: 1, kind, timestamp: version[0] }), 'utf8'));
  if (!event || event.kind !== kind) throw new Error('privacy state refused');
  return event;
}

/**
 * MSGR-16.1-DESKTOP: ONE effective reading for the screen, setters and send gates. Converged account-state keys override the
 * initial snapshot (a later snapshot may still carry stale settings). Missing keys use the snapshot; an unreadable snapshot,
 * account record or privacy value returns null, so every caller fails closed. No writes, network, logging or renderer data.
 */
export function readPrivacySettings(store: Pick<SyncStore, 'get'> | null, includePending = true): Settings | null {
  try {
    return store ? privacyFrom(store, () => readApplied(store), () => readAccountState(store).versions, includePending) : null;
  } catch { return null; }
}

/**
 * The same reading over a snapshot and account-state versions the caller ALREADY read (chats.ts typingMayLeave keeps its
 * one-read-per-record budget, MSGR-11.104-DESKTOP); only the retained-document record is read here. Fails closed to null.
 */
export function privacyOver(store: Pick<SyncStore, 'get'>, applied: ReturnType<typeof readApplied>,
  versions: ReturnType<typeof readAccountState>['versions'], includePending = true): Settings | null {
  try { return privacyFrom(store, () => applied, () => versions, includePending); } catch { return null; }
}

function privacyFrom(store: Pick<SyncStore, 'get'>, snapshot: () => ReturnType<typeof readApplied>,
  accountVersions: () => ReturnType<typeof readAccountState>['versions'], includePending: boolean): Settings | null {
  { // throws on an unreadable record or value; both exported readers turn that into null (fail closed)
    if (hasHeldPrivacy(store)) return null;
    const applied = snapshot();
    if (!applied) return null;
    // A reducer may have rewritten the snapshot before its ordering-record put failed. While a privacy document is retained
    // for re-apply (persisted below OR held in memory above), neither record is sufficient authority to open a gate.
    // Resume retries it before a later setter builds. Setter intent settling never releases an unapplied retry's gate.
    for (const retained of readAccountProgress(store).inbound) {
      const event = decodeAccountDocument(Buffer.from(retained, 'base64'));
      if (event?.kind === 'privacySync' || event?.kind === 'numberPrivacySync') return null;
    }
    const versions = accountVersions(), settings = { ...applied.settings };
    if (versions.privacy) {
      const event = document(versions.privacy, 'privacySync');
      if (event.kind !== 'privacySync') return null;
      Object.assign(settings, { readReceipts: event.readReceipts, typingIndicators: event.typingIndicators,
        linkPreviews: event.linkPreviews, defaultTimerSeconds: event.defaultTimerSeconds });
    }
    if (versions[numberPrivacyKey]) {
      const event = document(versions[numberPrivacyKey], 'numberPrivacySync');
      if (event.kind !== 'numberPrivacySync') return null;
      Object.assign(settings, { numberVisibility: event.numberVisibility, findByNumber: event.findByNumber });
    }
    // Setters read only converged values (includePending=false), so an intent cannot turn its own durable write into a no-op.
    if (includePending) for (const { setting, value } of pending.get(storeKey(store)) ?? []) {
      if ((setting === 'readReceipts' || setting === 'typingIndicators') && value === 'off') settings[setting] = false;
      if (setting === 'findByNumber' && value === 'nobody') settings.findByNumber = 'nobody';
      if (setting === 'numberVisibility') {
        const order = ['nobody', 'myContacts', 'everyone'];
        if (order.indexOf(value) >= 0 && order.indexOf(value) < order.indexOf(settings.numberVisibility)) settings.numberVisibility = value as Settings['numberVisibility'];
      }
    }
    return Object.freeze(settings);
  }
}
