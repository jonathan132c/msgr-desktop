import { findByNumberValues, numberVisibilities, type FindByNumber, type NumberPrivacySync, type NumberVisibility, type PrivacySync } from './account-sync-codec.js';
import { numberPrivacyKey, readAccountState } from './account-sync-reducers.js';
import type { EmitResult } from './account-sync.js';
import type { DeviceStore } from './device-store.js';
import { readPrivacySettings, restrictPrivacy } from './privacy-state.js';

/**
 * The privacy toggles (MSGR-16.1-DESKTOP), main process only: read receipts, typing indicators, who can see my number and who
 * can find me by number, the SAME account settings as the phone (docs/product/desktop-spec.md "Privacy and security").
 *   - status(): the EFFECTIVE values, i.e. exactly what the send paths enforce: readPrivacySettings overlays converged
 *     privacySync / numberPrivacySync values over profile/linked-state. Unlinked, not synced yet or unreadable -> `synced` false and the
 *     most private values (off, off, nobody, nobody): the screen never shows a toggle more open than what is enforced.
 *   - set(setting, value): ONE sealed own-device document through account-sync.ts emit (applied locally FIRST, on the same
 *     serial lane every receipt / typing seal runs on, so a send queued after the change can never use the old value; then
 *     one own-aci outbox entry, retained offline). Read receipts / typing indicators: ONE published privacySync carrying the
 *     four converged fields with only the changed one replaced (as disappearing.ts setDefaultTimer does). Number settings: ONE
 *     desktop-PROPOSED numberPrivacySync carrying both (contracts/msgr-16-1-desktop.yaml). Timestamp max(now, stored + 1), so
 *     the change wins over what this computer holds. The value already in force sends nothing. Every privacySync writer on
 *     this computer (here and the default timer) builds its document on the account-sync lane, so two changes made in a row
 *     never both start from the same converged value and lose one.
 *     Restrictive intent also gates synchronously until the write settles (privacy-state.ts restrictPrivacy), so a typing
 *     job queued BEFORE the toggle but not yet sealed is suppressed too. Permissive intent never opens a gate before apply.
 * Number enforcement: this computer has NO number discovery or lookup path at all (it never registers, never reads an address
 * book; New message resolves already-synced contacts locally; no capability answer carries a number), so the two number
 * settings persist, display and sync between linked computers; two-way sync with the phone apps is out of scope per AC1
 * (MSGR-483 Android, MSGR-484 iOS) and a phone ignores numberPrivacySync until then. Refused whole (throws) on a setting or
 * value outside the lists; nothing here logs.
 */
export const privacySettings = Object.freeze(['readReceipts', 'typingIndicators', 'numberVisibility', 'findByNumber'] as const);
export type PrivacySetting = (typeof privacySettings)[number];
export type PrivacyState = Readonly<{ synced: boolean; readReceipts: boolean; typingIndicators: boolean; numberVisibility: NumberVisibility; findByNumber: FindByNumber }>;
/** The switches' wire values on the boundary ('on' | 'off'); the number settings use the snapshot's enum spellings. */
export const switchValues = Object.freeze(['on', 'off'] as const);
/** What is shown (and was enforced all along) when nothing readable is synced: the most private reading. */
export const failClosed: PrivacyState = Object.freeze({ synced: false, readReceipts: false, typingIndicators: false, numberVisibility: 'nobody', findByNumber: 'nobody' });

export type PrivacyStore = Pick<DeviceStore, 'get' | 'put'>;
export interface PrivacyPorts {
  store(): PrivacyStore | null;
  linked(): boolean;
  now(): number;
  /** account-sync.ts emit(): local apply first, then one sealed own-device send. */
  emit(event: () => PrivacySync | NumberPrivacySync | null): Promise<EmitResult>;
}
export interface Privacy {
  status(): PrivacyState;
  set(setting: string, value: string): Promise<boolean>;
  settled(): Promise<void>;
}

const refused = () => new Error('privacy refused');
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v);

export function createPrivacy(ports: PrivacyPorts): Privacy {
  const inFlight = new Set<Promise<unknown>>();
  const ready = () => { try { return ports.linked() ? ports.store() : null; } catch { return null; } };
  const write = async (store: PrivacyStore, setting: PrivacySetting, value: string): Promise<boolean> => {
    let available = false;
    // emit queues synchronously; the callback reads/builds only once its turn on the production sync lane arrives.
    const outcome = await ports.emit(() => {
      const s = ready() === store ? readPrivacySettings(store, false) : null;
      if (!s) return null;
      available = true;
      const state = readAccountState(store);
      if (setting === 'readReceipts' || setting === 'typingIndicators') {
        const on = value === 'on';
        if (s[setting] === on) return null;
        return { v: 1, kind: 'privacySync', timestamp: Math.max(ports.now(), (state.versions.privacy?.[0] ?? -1) + 1),
          readReceipts: setting === 'readReceipts' ? on : s.readReceipts, typingIndicators: setting === 'typingIndicators' ? on : s.typingIndicators,
          linkPreviews: s.linkPreviews, defaultTimerSeconds: s.defaultTimerSeconds };
      }
      if (s[setting] === value) return null;
      return { v: 1, kind: 'numberPrivacySync', timestamp: Math.max(ports.now(), (state.versions[numberPrivacyKey]?.[0] ?? -1) + 1),
        numberVisibility: setting === 'numberVisibility' ? value as NumberVisibility : s.numberVisibility,
        findByNumber: setting === 'findByNumber' ? value as FindByNumber : s.findByNumber };
    });
    if (!available) return false;
    if (outcome === 'refused') throw refused();
    if (outcome !== 'sent' && outcome !== 'unsent' && outcome !== 'unchanged') return false;
    const applied = ready() === store ? readPrivacySettings(store, false) : null;
    return applied?.[setting] === (setting === 'readReceipts' || setting === 'typingIndicators' ? value === 'on' : value);
  };
  return Object.freeze({
    status: (): PrivacyState => {
      const store = ready(), s = readPrivacySettings(store);
      if (!s) return failClosed;
      return Object.freeze({ synced: true, readReceipts: s.readReceipts === true, typingIndicators: s.typingIndicators === true,
        numberVisibility: oneOf(numberVisibilities, s.numberVisibility) ? s.numberVisibility : 'nobody', findByNumber: oneOf(findByNumberValues, s.findByNumber) ? s.findByNumber : 'nobody' });
    },
    set: async (setting: string, value: string) => {
      if (!oneOf(privacySettings, setting)) throw refused();
      const allowed: readonly string[] = setting === 'numberVisibility' ? numberVisibilities : setting === 'findByNumber' ? findByNumberValues : switchValues;
      if (!allowed.includes(value)) throw refused();
      const store = ready();
      if (!store) return false;
      const release = restrictPrivacy(store, setting, value);
      const p = write(store, setting, value);
      inFlight.add(p); void p.finally(() => { release(); inFlight.delete(p); }).catch(() => undefined);
      return p;
    },
    settled: async () => { while (inFlight.size > 0) await Promise.allSettled([...inFlight]); },
  });
}
