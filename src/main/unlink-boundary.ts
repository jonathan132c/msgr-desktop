import type { LinkedDeviceContext } from './identity-adapter.js';
import { defaultDeviceName } from './provisioning.js';
import type { CapabilityHandlersFor } from './security.js';
import type { UnlinkService } from './unlink.js';

/**
 * The Settings > Linked devices capabilities (MSGR-12.9-DESKTOP), reached only through dispatchCapability().
 * settings.devices is READ-ONLY: it describes this computer (a linked device cannot list the account's other devices:
 * GET /v1/devices is primary-only on the server) and no channel exists that could mint a link code or link another
 * device. unlink.confirm is the confirmed "Unlink this computer": the renderer's Cancel never reaches the main process.
 * Neither takes input, and neither returns an account id, device id, credential or key.
 */
export type DeviceView = { schemaVersion: number; state: string; deviceName: string; remoteRevocationPending: boolean };
export interface UnlinkBoundaryPorts {
  context(): LinkedDeviceContext;
  unlink(): UnlinkService;
  /** Whether a remote revocation is still owed (wipe.ts readPendingRevocation). */
  pendingRevocation(): Promise<boolean>;
}
const viewState = (ctx: LinkedDeviceContext) => (ctx.state === 'ready-for-initial-sync' ? 'linked' : ctx.state);

export function unlinkBoundary(ports: UnlinkBoundaryPorts): CapabilityHandlersFor<'settings.devices' | 'unlink.confirm'> {
  return Object.freeze({
    'settings.devices': async (): Promise<DeviceView> => {
      const state = ports.unlink().state() === 'unlinking' ? 'unlinking' : viewState(ports.context());
      return { schemaVersion: 1, state, deviceName: state === 'linked' ? defaultDeviceName : '',
        remoteRevocationPending: await ports.pendingRevocation() };
    },
    'unlink.confirm': async () => ({ schemaVersion: 1, state: await ports.unlink().confirmUnlink() }),
  });
}
