import type { ChatsStore } from './chats.js';
import { createCallDevices, isCallKind, type CallDevices, type CallKind } from './call-devices.js';
import { createElectronCallDevices } from './call-devices-host.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * The call-device capabilities (MSGR-15.14-DESKTOP), reached only through dispatchCapability() (shapes: call-devices-security.ts):
 *   - calls.devices {revision} -> the view (a long-poll of at most a second), calls.device {kind, index} -> one listed device;
 *   - calls.allow {kind} -> {state}: the in-context ask. It reaches main only over calls:trusted-allow (voice-record-boundary.ts
 *     bindWorkspaceCapabilities), which the preload sends once, right after the user's own trusted click on that kind's Choose
 *     button, and which is refused unless the sender is the current, focused workspace window; here it is also answered without
 *     asking unless the main window is focused;
 *   - calls.choose {kind, ref} -> the view: persists the explicit choice; answered with the unchanged view, nothing written, unless
 *     the main window is focused.
 * Refs are opaque per launch; no device ID, label digest or key crosses. A kind outside the closed set refuses the whole call.
 */
type CallsCapability = 'calls.devices' | 'calls.device' | 'calls.allow' | 'calls.choose';
const kindOf = (kind: string): CallKind => { if (!isCallKind(kind)) throw new Error('call kind refused'); return kind; };

/** `focused`: a window that may ask (the workspace or, MSGR-15.11-DESKTOP, the call window) is focused; `mainFocused`: the WORKSPACE window is
 *  focused. calls.choose is workspace-only (not in call-security.ts callWindowChannels), so a focused call window never lets it write. */
export function callDevicesBoundary(devices: CallDevices, focused: () => boolean, mainFocused: () => boolean = focused): CapabilityHandlersFor<CallsCapability> {
  return Object.freeze({
    'calls.devices': ({ revision }) => devices.status(revision),
    'calls.device': ({ kind, index }) => devices.device(kindOf(kind), index),
    'calls.allow': async ({ kind }) => {
      const asked = kindOf(kind);
      if (focused()) return { schemaVersion: 1, state: await devices.allow(asked) };
      return { schemaVersion: 1, state: (await devices.status(-2))[`${asked}State`] };
    },
    // MSGR-11.257-DESKTOP nit 1: like calls.allow, answered with the unchanged view (no write) unless the main window is focused. The
    // preload-gesture / private-route layer calls.allow has is declined: choose prompts the OS for nothing and opens no device, it only
    // seals a preference for a ref main itself listed, after the user's consented, trusted Choose, and the renderer sends it only on a
    // trusted change; a calls:trusted-choose route would widen preload.cjs, voice-record-boundary.ts bindWorkspaceCapabilities and the contract.
    'calls.choose': ({ kind, ref }) => {
      const chosen = kindOf(kind);
      return mainFocused() ? devices.choose(chosen, ref) : devices.status(-2);
    },
  });
}

/** main.ts's one composition: the pure service over the production Electron hosts (its only authority: the private host windows). */
export function composeCallDevices(runtime: Parameters<typeof createElectronCallDevices>[0],
  base: { store(): ChatsStore | null; allowed(): boolean; callOwned?(): boolean }): CallDevices {
  return createCallDevices({ ...base, ...createElectronCallDevices(runtime),
    timer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); } });
}
