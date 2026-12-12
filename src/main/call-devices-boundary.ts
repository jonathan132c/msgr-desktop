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
 *   - calls.choose {kind, ref} -> the view: persists the explicit choice.
 * Refs are opaque per launch; no device ID, label digest or key crosses. A kind outside the closed set refuses the whole call.
 */
type CallsCapability = 'calls.devices' | 'calls.device' | 'calls.allow' | 'calls.choose';
const kindOf = (kind: string): CallKind => { if (!isCallKind(kind)) throw new Error('call kind refused'); return kind; };

export function callDevicesBoundary(devices: CallDevices, focused: () => boolean): CapabilityHandlersFor<CallsCapability> {
  return Object.freeze({
    'calls.devices': ({ revision }) => devices.status(revision),
    'calls.device': ({ kind, index }) => devices.device(kindOf(kind), index),
    'calls.allow': async ({ kind }) => {
      const asked = kindOf(kind);
      if (focused()) return { schemaVersion: 1, state: await devices.allow(asked) };
      return { schemaVersion: 1, state: (await devices.status(-2))[`${asked}State`] };
    },
    'calls.choose': ({ kind, ref }) => devices.choose(kindOf(kind), ref),
  });
}

/** main.ts's one composition: the pure service over the production Electron hosts (its only authority: the private host windows). */
export function composeCallDevices(runtime: Parameters<typeof createElectronCallDevices>[0],
  base: { store(): ChatsStore | null; allowed(): boolean }): CallDevices {
  return createCallDevices({ ...base, ...createElectronCallDevices(runtime),
    timer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); } });
}
