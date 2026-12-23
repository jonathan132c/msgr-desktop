import { app, BrowserWindow, MessageChannelMain, Notification, WebContentsView, powerMonitor, session, systemPreferences } from 'electron';
import { randomUUID } from 'node:crypto';
import { createCall, type CallPorts } from './call.js';
import type { CallDevices } from './call-devices.js';
import { createElectronCallMedia } from './call-media-electron.js';
import { callPeers } from './call-ports.js';
import { surfaceWindow, withRinging, type RingHandle, type RingingCall } from './call-ring.js';
import { bindCallMedia } from './call-video.js';
import { createCallWindows, type CallWindows } from './call-window.js';
import { callWindowEntrypoint, createElectronCallWindows, type CallWindowDeps } from './call-window-electron.js';
import type { ChatMember } from './chats.js';
import { screenshotProtectionAvailable } from './screenshot-protection.js';
import type { DisplayDecision } from './window-protection.js';

/**
 * MSGR-15.9-DESKTOP: main.ts's voice-call composition, moved here unchanged for main.ts's size gate. One call at a time over
 * listed, accepted, unblocked direct chats (call-ports.ts callPeers over the chat list and the block rule); call steps sealed per
 * peer device through the message path (envelope type `call`, never the outbox); TURN credentials from GET /v1/calling/turn;
 * media in ONE private sandboxed host per call (relay only, DTLS-SRTP, Opus; macOS asks the OS microphone permission first).
 * Unlink, revocation, idle expiry and the wipe end it synchronously (main.ts protectVoice's callers); nothing logs.
 * MSGR-15.10-DESKTOP: every leg consumes MSGR-15.14's CallDevices.forCall through call-video.ts bindCallMedia (the call acquires the
 * microphone, speaker and camera Settings > Calls chose); a video call's host is a view over a window (shown only while that window
 * may reveal media), and macOS asks the OS camera permission when the call's camera is turned on.
 * MSGR-15.13-DESKTOP: the call is built through call-ring.ts withRinging: an incoming call rings once (the card while the workspace window
 * is focused, else ONE OS notification with Answer / Decline where the platform has actions); Answer surfaces the workspace window (`open`
 * when it is closed) before answering; `redacted` / `screenLocked` keep a locked chat's or a locked screen's notification generic; the
 * `before-quit` hook latches the ringer off. A process that is not running cannot ring (no push wake).
 * MSGR-11.283-DESKTOP: the ring names its chat through the one-chat `member` port (chats.ts listedMember, not the whole list) and
 * re-checks a shown named notification on the `timer` port every ringRecheckMs (a lock arriving mid-ring replaces it with the generic one).
 * MSGR-15.15-DESKTOP: `history` / `seen` are call-history.ts record() / known() (main.ts builds the service); call.ts calls them, nothing else does.
 * MSGR-15.11-DESKTOP: the media window is now the CALL's own OS window (call-window.ts over call-window-electron.ts, `windows` on the answer):
 * the video view attaches to it and its own protection (hide / minimize / lock of THAT window) decides whether it may show; the workspace
 * window (`window`) no longer owns the call's media, it only decides where the ring shows. `focusMain` is Back to chat (main.ts shows and
 * focuses, or reopens, the workspace window). The call window carries its OWN screenshot shield: content protection ON (before it is shown,
 * re-asked on every revision move and every call.status poll) while the peer's chat requires blocking (`redacted` over `member`, an unlisted chat or a throw protects).
 * MSGR-16.3-DESKTOP: the flag is the floor (always on); a required peer's video also needs the `display` decision (MSGR-12.2: observed AND certified), else call.status says `withheld`.
 */
export type ComposedCall = RingingCall & Readonly<{ windows: CallWindows<BrowserWindow> & Readonly<{ entrypoint: string }> }>;

export function composeCall(ports: Pick<CallPorts, 'linked' | 'send' | 'turn' | 'history' | 'seen'> & { members(): readonly ChatMember[]; member(ref: string): ChatMember | null; blocked(aci: string): boolean;
  devices: CallDevices; window(): BrowserWindow | null; redacted(member: ChatMember): boolean; screenLocked(): boolean; open(): void; focusMain(): void;
  appLock: CallWindowDeps['appLock']; /** MSGR-16.3-DESKTOP: window-protection.ts composeDisplayDecision (screenshots.display): protected rendering needs it to allow. */ display: Pick<DisplayDecision, 'certified'> }): ComposedCall {
  let windows: CallWindows<BrowserWindow> | null = null;
  const host = createElectronCallMedia({ BrowserWindow, MessageChannelMain, WebContentsView, session },
    { microphone: () => (process.platform === 'darwin' ? systemPreferences.askForMediaAccess('microphone') : Promise.resolve(true)),
      camera: () => (process.platform === 'darwin' ? systemPreferences.askForMediaAccess('camera') : Promise.resolve(true)),
      window: () => windows?.current() ?? null, allowed: () => windows?.mayReveal() === true });
  const media = bindCallMedia({ devices: ports.devices, host });
  const focused = () => { const w = ports.window(); return w !== null && !w.isDestroyed() && w.isVisible() && !w.isMinimized() && w.isFocused(); };
  const call = withRinging(createCall, { now: Date.now, uuid: randomUUID, linked: () => ports.linked(),
    timer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); },
    ...callPeers(() => ports.members(), (aci) => ports.blocked(aci)),
    send: (aci, doc) => ports.send(aci, doc), media, turn: () => ports.turn(),
    history: (event) => ports.history?.(event), seen: (callId) => ports.seen?.(callId) === true }, // MSGR-15.15-DESKTOP: the call history (call-history.ts), one record per callId
  { focused, member: (ref) => ports.member(ref), redacted: (m) => ports.redacted(m), screenLocked: () => ports.screenLocked(),
    timer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); },
    actions: process.platform === 'darwin' || process.platform === 'win32',
    notify: (o) => { if (!Notification.isSupported()) return null; const n = new Notification(o); n.show(); return n as unknown as RingHandle; },
    surface: () => surfaceWindow(ports.window(), ports.open) });
  app.on('before-quit', () => call.stop());
  // The call window's screenshot shield: the peer's listed chat requires blocking (the ring's `redacted` rule); unlisted or any doubt = protect.
  // MSGR-11.285 nit 3, DECLINED (per-poll lookup kept, fail-open memo refused): (a) the per-poll re-ask IS the MSGR-15.11 review-round-3 requirement, because a
  // peer's screenshotPolicy moves no call revision; (b) a per-peerRef cache or a bounded re-check timer (the ring's ringRecheckMs) fails OPEN: a requirement turned
  // on, a peer chat unlisted (Delete or Block) or a record turned unreadable mid-call would leave a window showing live video capturable until the cache or timer
  // lapsed (the ring only re-titles a notification, so a timer was acceptable there), and chats.ts exposes no chat-list revision to key a memo on; (c) the cost is
  // bounded: listedMember (MSGR-11.283) titles one row and reads drafts at most once, no list is built or sorted, and it is asked only while a call window exists,
  // about once a second per visible renderer (call-window.js asks nothing while document.hidden), plus once per call revision move; (d) the shield already skips
  // setContentProtection when nothing changed.
  const shielded = (): boolean => { try { const m = ports.member(call.view().peerRef); return m === null || ports.redacted(m); } catch { return true; } };
  const made = createCallWindows<BrowserWindow>({ call, focusMain: () => ports.focusMain(),
    create: createElectronCallWindows({ BrowserWindow, powerMonitor }, { linked: () => ports.linked(), protectCamera: () => call.protectCamera(), shielded,
      protectable: () => screenshotProtectionAvailable(process.platform), certified: () => ports.display.certified(), appLock: ports.appLock }) });// MSGR-16.2-DESKTOP: a locked app hides every call window's video and Cmd/Ctrl+L locks from it
  windows = made;
  return Object.freeze({ ...call, windows: Object.freeze({ ...made, entrypoint: callWindowEntrypoint }) });
}
