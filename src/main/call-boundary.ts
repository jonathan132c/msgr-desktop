import type { Call } from './call.js';
import type { CallPeerView } from './call-security.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * MSGR-15.9-DESKTOP: the call channels (shapes in call-security.ts). call.place takes the chat list's opaque row ref (call.ts
 * re-derives it against the listed, accepted, unblocked direct chats; anything else is placed: false); call.accept / call.end /
 * call.mute act on the ONE current call; call.status answers its state words; call.peer answers the current call's peer as the
 * profiles.view shape (main.ts: profile-boundary.ts's own view of that row ref at index -1, so the call UI shows exactly the
 * MSGR-15.18-DESKTOP display fallback and the decrypted, protection-gated picture the chat shows), an empty `none` view without
 * a call. call.status's `ringback` (MSGR-15.17-DESKTOP) is the outgoing tone playing, as call.ts reports it. No call service (unlinked / not composed) answers unlinked and refuses every action. Nothing logs. call.place / call.accept
 * open the microphone: IPC reaches them only as call:trusted-place / call:trusted-accept (call-security.ts trustedCallRoutes, bound by
 * voice-record-boundary.ts bindWorkspaceCapabilities), whose only caller is the preload's own trusted-gesture listener.
 */
type Channels = 'call.status' | 'call.place' | 'call.accept' | 'call.end' | 'call.mute' | 'call.peer';
const emptyPeer = (revision: number): CallPeerView => ({ schemaVersion: 1, state: 'none', width: 0, height: 0, rgba: '', found: false, name: '', about: '',
  members: 0, sharedName: '', username: '', allowsShots: false, revision });

export function callBoundary(call: () => Call | null, peer: (rowRef: string) => CallPeerView | Promise<CallPeerView>): CapabilityHandlersFor<Channels> {
  const view = () => call()?.view() ?? { state: 'unlinked' as const, reason: '' as const, peerRef: '', incoming: false, muted: false, ringback: false, revision: 0 };
  return Object.freeze({
    'call.status': () => { const v = view(); return { schemaVersion: 1, state: v.state, reason: v.reason, incoming: v.incoming, muted: v.muted, ringback: v.ringback, revision: v.revision }; },
    'call.place': async ({ ref }: { ref: string }) => {
      const service = call(), placed = service ? await service.place(ref) : false;
      return { schemaVersion: 1, placed, state: view().state };
    },
    'call.accept': async () => {
      const service = call(), accepted = service ? await service.accept() : false;
      return { schemaVersion: 1, accepted, state: view().state };
    },
    'call.end': () => ({ schemaVersion: 1, done: call()?.end() ?? false, state: view().state }),
    'call.mute': async ({ on }: { on: boolean }) => {
      const service = call(), done = service ? await service.mute(on) : false;
      return { schemaVersion: 1, done, muted: view().muted };
    },
    'call.peer': () => {
      const v = view();
      return v.peerRef ? peer(v.peerRef) : emptyPeer(0);
    },
  });
}
