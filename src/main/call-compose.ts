import { BrowserWindow, MessageChannelMain, WebContentsView, session, systemPreferences } from 'electron';
import { randomUUID } from 'node:crypto';
import { createCall, type Call, type CallPorts } from './call.js';
import type { CallDevices } from './call-devices.js';
import { createElectronCallMedia } from './call-media-electron.js';
import { callPeers } from './call-ports.js';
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
 */
export function composeCall(ports: Pick<CallPorts, 'linked' | 'send' | 'turn'> & { members(): readonly ChatMember[]; blocked(aci: string): boolean;
  devices: CallDevices; window(): BrowserWindow | null; allowed(): boolean }): Call {
  const host = createElectronCallMedia({ BrowserWindow, MessageChannelMain, WebContentsView, session },
    { microphone: () => (process.platform === 'darwin' ? systemPreferences.askForMediaAccess('microphone') : Promise.resolve(true)),
      camera: () => (process.platform === 'darwin' ? systemPreferences.askForMediaAccess('camera') : Promise.resolve(true)),
      window: () => ports.window(), allowed: () => ports.allowed() });
  const media = bindCallMedia({ devices: ports.devices, host });
  return createCall({ now: Date.now, uuid: randomUUID, linked: () => ports.linked(),
    timer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); },
    ...callPeers(() => ports.members(), (aci) => ports.blocked(aci)),
    send: (aci, doc) => ports.send(aci, doc), media, turn: () => ports.turn() });
}
