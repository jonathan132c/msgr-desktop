import { BrowserWindow, MessageChannelMain, session, systemPreferences } from 'electron';
import { randomUUID } from 'node:crypto';
import { createCall, type Call, type CallPorts } from './call.js';
import { createElectronCallMedia } from './call-media-electron.js';
import { callPeers } from './call-ports.js';
import type { ChatMember } from './chats.js';

/**
 * MSGR-15.9-DESKTOP: main.ts's voice-call composition, moved here unchanged for main.ts's size gate. One call at a time over
 * listed, accepted, unblocked direct chats (call-ports.ts callPeers over the chat list and the block rule); call steps sealed per
 * peer device through the message path (envelope type `call`, never the outbox); TURN credentials from GET /v1/calling/turn;
 * media in ONE hidden sandboxed host per call (relay only, DTLS-SRTP, Opus; macOS asks the OS microphone permission first).
 * Unlink, revocation, idle expiry and the wipe end it synchronously (main.ts protectVoice's callers); nothing logs.
 */
export function composeCall(ports: Pick<CallPorts, 'linked' | 'send' | 'turn'> & { members(): readonly ChatMember[]; blocked(aci: string): boolean }): Call {
  const host = createElectronCallMedia({ BrowserWindow, MessageChannelMain, session },
    { microphone: () => (process.platform === 'darwin' ? systemPreferences.askForMediaAccess('microphone') : Promise.resolve(true)) });
  return createCall({ now: Date.now, uuid: randomUUID, linked: () => ports.linked(),
    timer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); },
    ...callPeers(() => ports.members(), (aci) => ports.blocked(aci)),
    send: (aci, doc) => ports.send(aci, doc), media: (events) => host(events), turn: () => ports.turn() });
}
