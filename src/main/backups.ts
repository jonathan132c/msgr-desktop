import { syncedBackupStatus } from './account-sync-reducers.js';
import type { BackupPlan, BackupState } from './account-sync-codec.js';
import type { SyncStore } from './sync.js';

/**
 * Settings > Secure backups (MSGR-16.9-DESKTOP; pure, main process only, the policy's single owner). The phone owns secure backups
 * and the recovery key (msgr-ios MSGR-9.3..9.6-IOS): this computer never creates, uploads, restores or schedules a backup, never
 * holds or takes a recovery key and never buys a plan. It only SHOWS the phone's status, as the phone last synced it through the
 * desktop-PROPOSED backupStatusSync (account-sync-codec.ts; LWW on the account-state `backupStatus` key):
 *   - ready: a converged status reported less than staleAfterMs ago on the injected clock;
 *   - stale: the same status reported staleAfterMs or longer ago, or (MSGR-11.149-DESKTOP) dated more than maxReportSkewMs after
 *     now (a phone clock running ahead: shown, but named as possibly out of date, never as a success);
 *   - unavailable: unlinked, no store, no status ever synced, or an unreadable / off-schema record (fail closed: nothing is guessed,
 *     so an unknown status never reads as On or as a recent backup).
 * staleAfterMs is a desktop-PROPOSED value (contracts/msgr-16-9-desktop.yaml): no artboard or phone constant names one. The phone
 * backs up daily (msgr-ios BackupSetupPresenter.footnote, "Daily over Wi-Fi") and each upload moves its last success, so a status
 * a week old means the phone has not reported for seven daily runs. Every label the section shows is owned here (the MSGR-11.109
 * pattern), so the renderer holds no copy: the iOS words where iOS has them (BackupState.displayName "Off" / "Pending first
 * backup" / "On"; BackupSetupPresenter's "Never" and tier copy), the artboard's Free plan line (DesktopSettings.dc.html).
 * maxReportSkewMs (5 minutes, desktop-PROPOSED) is the small clock skew a report may carry into the future and still read as
 * current; past it (strictly greater, as pins.ts maxPinSkewMs) the report is stale until this clock catches up, so a phone clock
 * that is far ahead can never keep the section ready. Nothing logs.
 */
export const staleAfterMs = 7 * 24 * 60 * 60 * 1000;
export const maxReportSkewMs = 5 * 60 * 1000;
export type BackupViewState = 'ready' | 'stale' | 'unavailable';
export type BackupView = Readonly<{ state: BackupViewState; backup: BackupState | null; plan: BackupPlan | null; lastSuccessAt: number | null; reportedAt: number | null }>;
export const backupCopy = Object.freeze({
  status: Object.freeze({ off: 'Off', pendingFirstBackup: 'Pending first backup', on: 'On' } as const),
  plan: Object.freeze({ free: 'Free · all text and last 45 days of media', paid: 'Paid · all media, full history up to 100 GB', none: 'None' } as const),
  never: 'Never',
  unavailable: 'Unavailable',
  ready: 'Synced from your phone. Backups are changed there.',
  stale: (reported: string) => `Your phone last reported this on ${reported}. It may have changed since.`,
  missing: 'This computer cannot read your backup status from your phone yet.',
});
const unavailable: BackupView = Object.freeze({ state: 'unavailable', backup: null, plan: null, lastSuccessAt: null, reportedAt: null });

/** The status shown now. `now` is the injected clock (main.ts: Date.now); never a guess on any doubt. */
export function backupStatusView(store: Pick<SyncStore, 'get'> | null, linked: boolean, now: number): BackupView {
  if (!linked || !store || !Number.isSafeInteger(now)) return unavailable;
  let status;
  try { status = syncedBackupStatus(store); } catch { return unavailable; }
  if (!status) return unavailable;
  const state: BackupViewState = status.timestamp > now + maxReportSkewMs || now - status.timestamp >= staleAfterMs ? 'stale' : 'ready';
  return Object.freeze({ state, backup: status.state, plan: status.plan, lastSuccessAt: status.lastSuccessAt, reportedAt: status.timestamp });
}
/** A time as the section writes it (the machine's locale and time zone, date and time). */
export const timeLabel = (ms: number): string => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export type BackupLabels = Readonly<{ state: BackupViewState; backup: string; status: string; plan: string; lastBackup: string; note: string }>;
/** The words of one view: `backup` is the phone's raw state ('' when unavailable), for the renderer's data attribute only. */
export function backupLabels(view: BackupView): BackupLabels {
  if (view.state === 'unavailable' || view.backup === null || view.reportedAt === null) {
    return { state: 'unavailable', backup: '', status: backupCopy.unavailable, plan: backupCopy.unavailable, lastBackup: backupCopy.unavailable, note: backupCopy.missing };
  }
  return { state: view.state, backup: view.backup, status: backupCopy.status[view.backup], plan: backupCopy.plan[view.plan ?? 'none'],
    lastBackup: view.lastSuccessAt === null ? backupCopy.never : timeLabel(view.lastSuccessAt),
    note: view.state === 'stale' ? backupCopy.stale(timeLabel(view.reportedAt)) : backupCopy.ready };
}
