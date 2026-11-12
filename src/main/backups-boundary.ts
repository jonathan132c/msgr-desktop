import { backupLabels, backupStatusView } from './backups.js';
import type { CapabilityHandlersFor } from './security.js';
import type { SyncStore } from './sync.js';

/**
 * Settings > Secure backups (MSGR-16.9-DESKTOP), reached only through dispatchCapability(). ONE read-only capability:
 *   backups.status {} -> {state, backup, status, plan, lastBackup, note}: the phone-synced status as backups.ts words it (state
 *   ready | stale | unavailable; backup the phone's raw state off | pendingFirstBackup | on, '' when unavailable). Strings only:
 *   no aci, device id, key, timestamp epoch or archive detail crosses.
 * There is deliberately NO other backup channel: nothing creates, uploads, restores or schedules a backup, enters or exports a
 * recovery key or buys a plan (the phone owns all of it, MSGR-9.3..9.6-IOS). The ports are a read-only store view, the link
 * state and the injected clock; a non-integer clock refuses the whole call. Nothing logs.
 */
export type BackupsPorts = Readonly<{ store: () => Pick<SyncStore, 'get'> | null; linked: () => boolean; now: () => number }>;
const refused = () => new Error('backups refused');

export function backupsBoundary(ports: BackupsPorts): CapabilityHandlersFor<'backups.status'> {
  return Object.freeze({
    'backups.status': () => {
      const now = ports.now();
      if (!Number.isSafeInteger(now)) throw refused();
      return { schemaVersion: 1, ...backupLabels(backupStatusView(ports.store(), ports.linked(), now)) };
    },
  });
}
