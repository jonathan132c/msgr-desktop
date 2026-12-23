import type { BrowserWindow, Dialog, IpcMain } from 'electron';
import { capabilities, dispatchCapability, validateCapabilityRequest, type CapabilityHandlers, type CapabilityHandlersFor } from './security.js';
import { mayCallWindowSender, trustedCallOnly, trustedCallRoutes } from './call-security.js';
import type { ChatBlock } from './chat-block.js';
import type { Chats } from './chats.js';
import { viewOnceOpenRoute } from './view-once-security.js';
import type { VoiceRecorder } from './voice-record.js';

export function createVoiceRecordConsent() {
  let pending = false;
  let revision = 0;
  return Object.freeze({
    invalidate: () => { revision++; },
    async ask(current: () => boolean, prompt: () => Promise<boolean>): Promise<boolean> {
      if (pending || !current()) return false;
      const requested = revision;
      pending = true;
      try { return await prompt() && revision === requested && current(); }
      catch { return false; }
      finally { pending = false; }
    },
  });
}

export function canRecordVoice(chats: Pick<Chats, 'rows'>, blocks: Pick<ChatBlock, 'status'>, chat: string): boolean {
  if (!chats.rows().some((row) => row.ref === chat && row.kind === 'direct')) return false;
  const status = blocks.status(chat);
  return status.known && !status.blocked;
}

/**
 * The workspace IPC routes. Only the native dialog can authorize a recording start. MSGR-15.14-DESKTOP: calls.allow (the OS
 * camera / microphone consent) is bound only to calls:trusted-allow, which the preload sends only right after the user's own
 * trusted Choose click, and is answered only for the current, focused workspace window (else refused whole).
 * MSGR-11.287-DESKTOP nit 2: viewOnce.open (it consumes the item) is bound only to view-once:trusted-open, which the preload sends
 * only right after the user's own trusted Open / Try again click, and is answered only the same way (current, focused window).
 */
export function bindWorkspaceCapabilities(handlers: Partial<CapabilityHandlers>, ports: {
  ipc: Pick<IpcMain, 'handle' | 'removeHandler'>; dialog: Pick<Dialog, 'showMessageBox'>; entrypoint: string;
  window(): BrowserWindow | null; eligible(chat: string): boolean; consent: ReturnType<typeof createVoiceRecordConsent>;
  /**
   * MSGR-15.11-DESKTOP: the call's own window as a SECOND sender: its main frame at `entrypoint` (call-window.html), only while it is the
   * current call window, and only for callWindowChannels (any other channel from it, and call.place / call.accept, is refused). Its trusted
   * camera / switch / allow routes need THAT window focused; calls.allow from it asks for the camera only.
   */
  callWindow?: { window(): BrowserWindow | null; entrypoint: string };
}) {
  for (const channel of Object.keys(capabilities)) {
    // MSGR-15.9-DESKTOP: call.place / call.accept open the microphone too, so they are reachable only as their preload-owned trusted routes.
    const start = channel === 'voice.recordStart', allow = channel === 'calls.allow', open = channel === 'viewOnce.open';
    const trustedCallRoute = trustedCallOnly(channel) ? trustedCallRoutes[channel] : undefined;
    const route = start ? 'voice-record:trusted-start' : allow ? 'calls:trusted-allow' : open ? viewOnceOpenRoute : trustedCallRoute ?? channel;
    ports.ipc.removeHandler(route);
    ports.ipc.handle(route, async (event, payload: unknown) => {
      const win = ports.window(), frame = event.senderFrame;
      const current = () => win !== null && ports.window() === win && !win.isDestroyed() && event.sender === win.webContents &&
        frame === event.sender.mainFrame && frame.url === ports.entrypoint;
      const cw = ports.callWindow, cwin = cw?.window() ?? null;
      const fromCall = cw !== undefined && cwin !== null && !cwin.isDestroyed() && event.sender === cwin.webContents && frame === event.sender.mainFrame && frame.url === cw.entrypoint;
      const callFocused = cwin !== null && fromCall && cwin.isFocused();
      const callPayload = fromCall && !(allow && (payload as { kind?: unknown } | null)?.kind !== 'camera');
      let senderUrl = (channel.startsWith('voice.record') && !current()) || (allow && !(current() && win?.isFocused())) ||
        (open && !(current() && win?.isFocused() === true)) ? '' : frame?.url ?? '';
      // The call window is admitted as the workspace entrypoint, for its closed allowlist only (calls.allow: focused, the camera only).
      if (fromCall) senderUrl = mayCallWindowSender(channel) && callPayload && (!allow || callFocused) ? ports.entrypoint : '';
      let trustedRecord = false;
      if (start && current() && win?.isFocused()) {
        const verdict = validateCapabilityRequest(channel, payload);
        if (verdict.ok && 'chatRef' in verdict.request && typeof verdict.request.chatRef === 'string') {
          const chat = verdict.request.chatRef;
          trustedRecord = await ports.consent.ask(() => current() && ports.eligible(chat), async () => (await ports.dialog.showMessageBox(win, {
            type: 'question', message: 'Record a voice message?', detail: 'Messenger will use your selected microphone for this recording.',
            buttons: ['Cancel', 'Record'], defaultId: 0, cancelId: 0, noLink: true,
          })).response === 1);
        }
      }
      if (channel === 'voice.recordCancel' && current() && validateCapabilityRequest(channel, payload).ok) ports.consent.invalidate();
      // The trusted call routes act only for the current, focused workspace window's own main frame on the bundled entrypoint.
      const trustedCall = trustedCallRoute !== undefined && ((current() && win?.isFocused() === true) || (callFocused && senderUrl !== '')) && validateCapabilityRequest(channel, payload).ok;
      return dispatchCapability(handlers, { senderUrl, entrypoint: ports.entrypoint, channel, payload, trustedRecord, trustedCall });
    });
  }
}

type RecordingCapability = 'voice.recordStatus' | 'voice.recordList' | 'voice.recordDevice' | 'voice.recordChoose' |
  'voice.recordStart' | 'voice.recordStop' | 'voice.recordCancel' | 'voice.recordSend';
export function voiceRecordBoundary(recorder: VoiceRecorder): CapabilityHandlersFor<RecordingCapability> {
  const handlers: CapabilityHandlersFor<RecordingCapability> = {
    'voice.recordStatus': ({ revision }) => recorder.status(revision),
    'voice.recordList': () => recorder.list(),
    'voice.recordDevice': ({ index }) => recorder.device(index),
    'voice.recordChoose': ({ ref }) => recorder.choose(ref),
    'voice.recordStart': ({ chatRef }) => recorder.start(chatRef),
    'voice.recordStop': () => recorder.stop(),
    'voice.recordCancel': () => recorder.cancel(),
    'voice.recordSend': () => recorder.send(),
  };
  return Object.freeze(handlers);
}
