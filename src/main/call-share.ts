import { release as osRelease } from 'node:os';
import { maxShareLabel, maxShareSources, type shareKinds, type shareListStates } from './call-security.js';
import { baselineMatrix, certifiedRecords, protectedDisplayDecision, type CapabilityReport, type Decision, type HostIdentity } from './protection-capability.js';
import { hostIdentity, type ViewOnceHostInput } from './view-once-compose.js';

/**
 * MSGR-15.12-DESKTOP: the screen-share controller of a video call. Pure (no electron import, nothing logs, frozen results) over injected ports:
 * `list` (the Electron adapter's desktopCapturer listing, call-share-electron.ts), `consent` (the OS screen-recording consent), `ownSources`
 * (Messenger's own window / view source ids, never offered), `decision` (the MSGR-12.2 protected-display policy), `protectedNow` (a protected chat
 * or the call's own shielded chat is shown now), `locked` (screen lock or app lock), `timer` and `refs` (opaque refs). The listing exists only
 * after the user's trusted press, only while the OS consent is granted, and only for shareListMs; each row is an opaque per-listing ref (never the
 * source id, which stays in main until the private media host is handed the ONE chosen source), a closed kind and a bounded, control-stripped
 * label (a window title: the call-devices label precedent; no thumbnail ever crosses). take(ref) is the one door to a capture: it re-checks the
 * lock, the listing's age, the own-window exclusion and the MSGR-12.2 decision (a DISPLAY share is withheld while the decision denies and a
 * protected chat is shown; certifiedRecords() is empty, so production withholds whenever one is shown) and answers a closed word. While a
 * display share runs, recheck() asks the same question again and capturingDisplay() tells screenshot-compose.ts to lock every chat whose
 * requirement applies. Nothing here ever disables content protection.
 */
export const shareListMs = 60_000;
export type ShareKind = (typeof shareKinds)[number];
export type ShareListState = (typeof shareListStates)[number];
/** What the Electron adapter lists: the source id (kept in main), its kind and the OS's own name for it. */
export type RawSource = Readonly<{ id: string; kind: ShareKind; name: string }>;
export type ShareConsent = 'granted' | 'denied' | 'restricted' | 'not-determined' | 'unknown';
export interface SharePorts {
  list(): Promise<readonly RawSource[]>;
  consent(): ShareConsent;
  ownSources(): readonly string[];
  decision(): Decision;
  protectedNow(): boolean;
  locked(): boolean;
  timer(fn: () => void, ms: number): () => void;
  refs(): string;
}
export type ShareRow = Readonly<{ ref: string; kind: ShareKind; label: string }>;
export type ShareTaken = Readonly<{ state: 'ok'; id: string; kind: ShareKind; label: string } | { state: 'unavailable' | 'locked' | 'withheld' }>;
export interface ShareController {
  list(): Promise<Readonly<{ state: ShareListState; count: number; revision: number }>>;
  source(index: number): ShareRow | null;
  take(ref: string): ShareTaken;
  /** Cancel / Stop / any end: the listing is dropped and no share is held. Idempotent. */
  release(): void;
  /** 'withheld' while a display share runs and the policy now withholds it; else null. A throwing port reads as withheld (fail closed). */
  recheck(): 'withheld' | null;
  capturingDisplay(): boolean;
}

/**
 * The MSGR-12.2 decision port of a display share, built exactly as view-once-compose.ts builds its own: protectedDisplayDecision over the report, THIS host's
 * identity and the certification records, requiring `screenshot-exclusion`. Production passes only `app`: the report is baselineMatrix() (nothing observed) and the
 * records are certifiedRecords() (EMPTY until MSGR-16.14-DESKTOP), so it never allows. Tests inject `report` / `identity` / `records`; main.ts never does.
 */
export type ShareDecisionInput = Readonly<{ app: { version: string; electron?: string }; host?: ViewOnceHostInput; report?: CapabilityReport; identity?: HostIdentity; records?: readonly string[] }>;
export function shareDecision(input: ShareDecisionInput): () => Decision {
  const host = input.host ?? { platform: process.platform, release: osRelease(), arch: process.arch, env: process.env };
  const identity = input.identity ?? hostIdentity(host, input.app.version, input.app.electron ?? process.versions.electron ?? 'unknown', '0'.repeat(64));
  const report = input.report ?? baselineMatrix(identity.build, identity.probe);
  const records = input.records ?? certifiedRecords();
  return () => protectedDisplayDecision(report, identity, ['screenshot-exclusion'], records);
}

const control = /[\u0000-\u001f\u007f-\u009f]/g; // eslint-disable-line no-control-regex
const hex = /^[0-9a-f]{32}$/;
/** A window title as a picker label: control characters stripped, trimmed, cut to maxShareLabel; an empty one reads as its kind. */
export function shareLabelOf(name: unknown, kind: ShareKind): string {
  const text = (typeof name === 'string' ? name : '').replace(control, ' ').replace(/\s+/g, ' ').trim();
  return Array.from(text).slice(0, maxShareLabel).join('').slice(0, maxShareLabel) || (kind === 'display' ? 'Screen' : 'Window');
}

export function createShareController(ports: SharePorts): ShareController {
  let generation = 0, revision = 0, listing: Map<string, { id: string; kind: ShareKind; label: string }> | null = null, order: string[] = [], cancel: (() => void) | null = null;
  let active: ShareKind | null = null;
  const attempt = <T>(fn: () => T, doubt: T): T => { try { return fn(); } catch { return doubt; } };
  const drop = () => { generation++; cancel?.(); cancel = null; listing = null; order = []; };
  const withheldNow = () => !attempt(() => ports.decision().allow === true, false) && attempt(() => ports.protectedNow(), true);
  const isLocked = () => attempt(() => ports.locked(), true);
  return Object.freeze({
    async list() {
      drop();
      const mine = generation, mineRevision = ++revision;
      const answer = (state: ShareListState) => Object.freeze({ state, count: 0, revision: mineRevision });
      if (isLocked()) return answer('locked');
      const first = attempt(() => ports.consent(), 'unknown' as ShareConsent);
      if (first === 'denied' || first === 'restricted') return answer('denied');
      let raw: readonly RawSource[];
      try { raw = await ports.list(); } catch { return answer('unavailable'); }
      if (mine !== generation) return answer('unavailable'); // a Cancel, a lock or a newer listing overtook this one
      // macOS raises its screen-recording prompt on the first listing: the consent is read AGAIN afterwards, and only `granted` goes on.
      if (attempt(() => ports.consent(), 'unknown' as ShareConsent) !== 'granted') return answer('denied');
      if (isLocked()) return answer('locked');
      const own = new Set(attempt(() => ports.ownSources(), [] as readonly string[]));
      const rows = new Map<string, { id: string; kind: ShareKind; label: string }>(), seen = new Set<string>();
      const hold = withheldNow();
      let removed = 0;
      for (const source of Array.isArray(raw) ? raw : []) {
        if (rows.size >= maxShareSources) break;
        if (!source || typeof source.id !== 'string' || source.id === '' || (source.kind !== 'display' && source.kind !== 'window') || own.has(source.id) || seen.has(source.id)) continue;
        seen.add(source.id);
        if (source.kind === 'display' && hold) { removed++; continue; } // refused again at take(); not offered while it would be withheld
        let ref = '';
        for (let turn = 0; turn < 8 && (!hex.test(ref) || rows.has(ref)); turn++) ref = attempt(() => ports.refs(), '');
        if (!hex.test(ref) || rows.has(ref)) continue;
        rows.set(ref, { id: source.id, kind: source.kind, label: shareLabelOf(source.name, source.kind) });
      }
      if (rows.size === 0) return answer(removed > 0 ? 'withheld' : 'unavailable');
      listing = rows; order = [...rows.keys()];
      cancel = ports.timer(() => { if (mine === generation) drop(); }, shareListMs);
      return Object.freeze({ state: 'ready' as const, count: rows.size, revision: mineRevision });
    },
    source(index: number): ShareRow | null {
      const ref = listing ? order[index] : undefined, row = ref === undefined ? undefined : listing?.get(ref);
      return ref === undefined || !row ? null : Object.freeze({ ref, kind: row.kind, label: row.label });
    },
    take(ref: string): ShareTaken {
      if (!hex.test(ref) || !listing) return Object.freeze({ state: 'unavailable' as const });
      const row = listing.get(ref);
      if (!row) return Object.freeze({ state: 'unavailable' as const }); // a forged or older ref: the user's own listing stays
      if (isLocked()) { drop(); return Object.freeze({ state: 'locked' as const }); }
      if (attempt(() => ports.ownSources(), [] as readonly string[]).includes(row.id)) { drop(); return Object.freeze({ state: 'unavailable' as const }); }
      if (row.kind === 'display' && withheldNow()) { drop(); return Object.freeze({ state: 'withheld' as const }); }
      drop(); // a listing is spent by one choice
      active = row.kind;
      return Object.freeze({ state: 'ok' as const, id: row.id, kind: row.kind, label: row.label });
    },
    release() { drop(); active = null; },
    recheck() { return active === 'display' && withheldNow() ? 'withheld' : null; },
    capturingDisplay: () => active === 'display',
  });
}
