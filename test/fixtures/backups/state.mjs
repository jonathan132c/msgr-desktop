// TEST BUILD ONLY (MSGR-16.9-DESKTOP): Settings > Secure backups composed as main.ts composes it, over the account-state sync of
// fixtures/account-sync/harness.mjs (real encrypted store, real libsignal phone, the production sync.ts authorize-before-decrypt
// -> account-sync.ts apply -> account-sync-reducers.ts path): backups-boundary.ts over the harness's store, its link state and
// its CONTROLLED clock (h.clock.now, moved only by advance(); never Date.now), reached only through the production dispatcher
// (security.ts dispatchCapability). The phone's backupStatusSync documents are built here (`status`); every wait is the
// harness's own settled() signal, bounded and named.
import { backupsBoundary } from '../../../dist/main/backups-boundary.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import { pairedHarness } from '../account-sync/harness.mjs';

export const entry = 'file:///app/dist/renderer/index.html';
/** One phone backupStatusSync document (msgr-ios BackupState / BackupTier raw values, lastSuccessAt ms or null). */
export const status = (timestamp, state = 'on', plan = 'free', lastSuccessAt = timestamp - 60_000) => ({ v: 1, kind: 'backupStatusSync', timestamp, state, plan, lastSuccessAt });

/** The composition over a (relaunched) harness `h`. */
export function compose(h, { linked = () => h.context().state === 'ready-for-initial-sync' } = {}) {
  const handlers = backupsBoundary({ store: () => h.store(), linked, now: () => h.clock.now });
  const call = (channel = 'backups.status', payload = {}) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload });
  return { handlers, call, advance: (ms) => { h.clock.now += ms; } };
}

export async function backupsFixture(options) {
  const h = await pairedHarness();
  try {
    await h.settled('fixture settled');
    await h.phoneReads();
    return { h, ...compose(h, options), cleanup: () => h.cleanup() };
  } catch (error) { await h.cleanup(); throw error; }
}
