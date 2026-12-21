import { app, BrowserWindow, MessageChannelMain, Notification, WebContentsView, session, systemPreferences } from 'electron';
import { randomUUID } from 'node:crypto';
import { createCall, type CallPorts } from './call.js';
import type { CallDevices } from './call-devices.js';
import { createElectronCallMedia } from './call-media-electron.js';
import { callPeers } from './call-ports.js';
import { surfaceWindow, withRinging, type RingHandle, type RingingCall } from './call-ring.js';
import { bindCallMedia } from './call-video.js';
import type { ChatMember } from './chats.js';

/**
 * MSGR-15.9-DESKTOP: main.ts's voice-call composition, moved here unchanged for main.ts's size gate. One call at a time over
 * listed, accepted, unblocked direct chats (call-ports.ts callPeers over the chat list and the block rule); call steps sealed per
 * peer device through the message path (envelope type `call`, never the outbox); TURN credentials from GET /v1/calling/turn;
 * media in ONE private sandboxed host per call (relay only, DTLS-SRTP, Opus; macOS asks the OS microphone permission first).
 * Unlink, revocation, idle expiry and the wipe end it synchronously (main.ts protectVoice's callers); nothing logs.
 * MSGR-15.10-DESKTOP: every leg consumes MSGR-15.14's CallDevices.forCall through call-video.ts bindCallMedia (the call acquires the
 * microphone, speaker and camera Settings > Calls chose); a video call's host is a view over the workspace window (`window`,
 * shown only while `allowed()`), and macOS asks the OS camera permission when the call's camera is turned on.
 * MSGR-15.13-DESKTOP: the call is built through call-ring.ts withRinging: an incoming call rings once (the card while the workspace window
 * is focused, else ONE OS notification with Answer / Decline where the platform has actions); Answer surfaces the workspace window (`open`
 * when it is closed) before answering; `redacted` / `screenLocked` keep a locked chat's or a locked screen's notification generic; the
 * `before-quit` hook latches the ringer off. A process that is not running cannot ring (no push wake).
 * MSGR-11.283-DESKTOP: the ring names its chat through the one-chat `member` port (chats.ts listedMember, not the whole list) and
 * re-checks a shown named notification on the `timer` port every ringRecheckMs (a lock arriving mid-ring replaces it with the generic one).
 * MSGR-15.15-DESKTOP: `history` / `seen` are call-history.ts record() / known() (main.ts builds the service); call.ts calls them, nothing else does.
 */
export function composeCall(ports: Pick<CallPorts, 'linked' | 'send' | 'turn' | 'history' | 'seen'> & { members(): readonly ChatMember[]; member(ref: string): ChatMember | null; blocked(aci: string): boolean;
  devices: CallDevices; window(): BrowserWindow | null; allowed(): boolean; redacted(member: ChatMember): boolean; screenLocked(): boolean; open(): void }): RingingCall {
  const host = createElectronCallMedia({ BrowserWindow, MessageChannelMain, WebContentsView, session },
    { microphone: () => (process.platform === 'darwin' ? systemPreferences.askForMediaAccess('microphone') : Promise.resolve(true)),
      camera: () => (process.platform === 'darwin' ? systemPreferences.askForMediaAccess('camera') : Promise.resolve(true)),
      window: () => ports.window(), allowed: () => ports.allowed() });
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
  return call;
}
