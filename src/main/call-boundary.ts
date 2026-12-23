import type { Call } from './call.js';
import { withheldNoteText, type CallPeerView } from './call-security.js';
import type { CallWindows } from './call-window.js';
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
type Channels = 'call.status' | 'call.place' | 'call.accept' | 'call.end' | 'call.mute' | 'call.peer' | 'call.camera' | 'call.switchCamera' | 'call.videoArea' | 'call.window'
  | 'call.shareList' | 'call.shareSource' | 'call.share' | 'call.shareStop';
/**
 * MSGR-15.12-DESKTOP: the call's screen share (shapes in call-security.ts, the controller in call-share.ts). call.shareList lists the OS's displays
 * and windows (it opens the Screen Recording consent on macOS, so IPC reaches it only as call:trusted-share-list) and answers a closed state word
 * and a count; call.shareSource {index} answers one row as an opaque per-listing ref, a closed kind and a bounded label (no source id, no
 * thumbnail); call.share {ref} (trusted route call:trusted-share) starts capture of THAT listing row only; call.shareStop is Stop sharing AND
 * Cancel of the picker, one channel (it releases a pending listing). call.status also answers `share` / `shareLabel` and, next to the shield
 * refresh, re-asks the REQUIRED share policy check: a peer's screenshotPolicy moves no call revision, so a poll is what stops a running display
 * share the MSGR-12.2 policy now withholds. Nothing logs.
 */
export interface ShareListing { list(): Promise<{ state: string; count: number; revision: number }>; source(index: number): { ref: string; kind: string; label: string } | null;
  recheck(): 'withheld' | null; release(): void }
/*
 * MSGR-15.11-DESKTOP: the call's own window (call-window.ts). call.status carries its closed word `window` (none | shown | minimized; no
 * windows controller = none). call.place / call.accept open the window only once the call actually left this computer (placed / accepted
 * true; the controller itself opens it when the offer was sent or the answer was, and a call that never left opens none); call.window
 * {action} is Return to call (`show`: restores and focuses the SAME window, refused when there is none) and Back to chat (`chat`: focuses the
 * main window, the call goes on). Neither ends or changes the call.
 */
export type CallWindowsPort = Pick<CallWindows<unknown>, 'open' | 'show' | 'chat' | 'word' | 'refresh' | 'withheld'>;
/** Every call.status poll (~1 s from each renderer) re-asks the call window's screenshot shield: a peer's screenshotPolicy moves no call
 *  revision, so this poll is what applies a mid-call flip. A throwing refresh never stops status from answering. */
const refreshShield = (windows?: CallWindowsPort) => { try { windows?.refresh(); } catch { /* the window fails closed on its own */ } };
/*
 * MSGR-15.10-DESKTOP: call.place {ref, video} places a video call when `video`; call.camera {on} / call.switchCamera {ref} act on THIS
 * call's camera only (never Settings' choice) and, like place / accept, open a device, so IPC reaches them only as call:trusted-camera /
 * call:trusted-switch-camera; call.videoArea {x, y, width, height} tells the main process where the workspace shows the video. A
 * camera that cannot start answers its closed word (`denied`, `unavailable`) and leaves the call going; the answers carry no device
 * ID, label, frame or ref other than the opaque camera ref of status.
 */
const emptyPeer = (revision: number): CallPeerView => ({ schemaVersion: 1, state: 'none', width: 0, height: 0, rgba: '', found: false, name: '', about: '',
  members: 0, sharedName: '', username: '', allowsShots: false, revision });

export function callBoundary(call: () => Call | null, peer: (rowRef: string) => CallPeerView | Promise<CallPeerView>, windows: CallWindowsPort | undefined, shares: () => ShareListing | null):
  CapabilityHandlersFor<Channels> {
  const view = () => call()?.view() ?? { state: 'unlinked' as const, reason: '' as const, peerRef: '', incoming: false, muted: false, ringback: false, revision: 0,
    video: false, camera: 'off' as const, remoteVideo: false, cameraRef: '', share: 'off' as const, shareLabel: '' };
  const word = () => (call() ? windows?.word() ?? 'none' : 'none');
  /** MSGR-16.3-DESKTOP: the call window's required video is withheld now, with the closed note (never without a window). MSGR-11.289-DESKTOP nit 3: only in a
   *  VIDEO call: the note says "Video is hidden", and a voice call has no video to hide. The handle's own held / mayReveal gating (call-window-electron.ts) is
   *  unchanged: it has no call context, and only this copy moved. */
  const withheld = (v: { video: boolean }) => { const on = v.video === true && word() !== 'none' && windows?.withheld() === true; return { withheld: on, withheldNote: on ? withheldNoteText : '' }; };
  /** The MSGR-12.2 policy re-asked on every poll: a display share it now withholds ends `withheld` (synchronously, before the answer); a throw reads as withheld. */
  const recheckShare = () => {
    const service = call(), held = listing();
    if (!service || !held) return;
    let verdict: 'withheld' | null = null;
    try { verdict = held.recheck(); } catch { verdict = 'withheld'; }
    if (verdict) service.protectShare('withheld');
  };
  // `shares` is REQUIRED by the type (a composition cannot leave the feature unwired); a missing or throwing one is no share service, never a crash.
  const listing = (): ShareListing | null => { try { return call() ? shares() : null; } catch { return null; } };
  return Object.freeze({
    'call.status': () => { if (call()) { refreshShield(windows); recheckShare(); } const v = view(); return { schemaVersion: 1, state: v.state, reason: v.reason, incoming: v.incoming, muted: v.muted, ringback: v.ringback, revision: v.revision,
      video: v.video, camera: v.camera, remoteVideo: v.remoteVideo, cameraRef: v.cameraRef, window: word(), ...withheld(v), share: v.share, shareLabel: v.shareLabel }; },
    'call.shareList': async () => {
      const service = call(), l = listing(), v = view();
      // Only a video call in media lists anything; the voice call, an idle one and a missing service answer `unavailable` and open no OS consent.
      if (!service || !l || !v.video || (v.state !== 'connecting' && v.state !== 'in-call' && v.state !== 'signaling-reconnecting') || v.share === 'on') return { schemaVersion: 1, state: 'unavailable', count: 0, revision: 0 };
      const answer = await l.list();
      return { schemaVersion: 1, state: answer.state, count: answer.count, revision: answer.revision };
    },
    'call.shareSource': ({ index }: { index: number }) => {
      const row = listing()?.source(index) ?? null;
      return row ? { schemaVersion: 1, found: true, ref: row.ref, kind: row.kind, label: row.label } : { schemaVersion: 1, found: false, ref: '', kind: '', label: '' };
    },
    'call.share': async ({ ref }: { ref: string }) => {
      const service = call(), done = service ? await service.share(ref) : false;
      return { schemaVersion: 1, done, share: view().share };
    },
    'call.shareStop': () => {
      const service = call(), l = listing();
      let done = service ? service.shareStop() : false;
      if (l) { try { l.release(); done = true; } catch { /* the call's own stop already ran */ } } // Cancel of a pending picker is the same channel
      return { schemaVersion: 1, done, share: view().share };
    },
    'call.place': async ({ ref, video }: { ref: string; video: boolean }) => {
      const service = call(), placed = service ? await service.place(ref, { video: video === true }) : false;
      if (placed) windows?.open();
      return { schemaVersion: 1, placed, state: view().state };
    },
    'call.window': ({ action }: { action: string }) => {
      const w = call() ? windows : undefined;
      const done = w === undefined ? false : action === 'show' ? w.show() : action === 'chat' && w.word() !== 'none' ? w.chat() : false;
      return { schemaVersion: 1, done, window: word() };
    },
    'call.camera': async ({ on }: { on: boolean }) => {
      const service = call(), done = service ? await service.camera(on === true) : false;
      return { schemaVersion: 1, done, camera: view().camera };
    },
    'call.switchCamera': async ({ ref }: { ref: string }) => {
      const service = call(), done = service ? await service.switchCamera(ref) : false;
      return { schemaVersion: 1, done, camera: view().camera };
    },
    'call.videoArea': ({ x, y, width, height }: { x: number; y: number; width: number; height: number }) => ({ schemaVersion: 1, done: call()?.videoArea({ x, y, width, height }) ?? false }),
    'call.accept': async () => {
      const service = call(), accepted = service ? await service.accept() : false;
      if (accepted) windows?.open();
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
