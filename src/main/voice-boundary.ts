import type { CapabilityHandlersFor } from './security.js';
import type { VoicePlayback } from './voice-playback.js';
import type { Attachments } from './attachments.js';
import type { ChatBlock } from './chat-block.js';
import type { Chats } from './chats.js';
import type { MessageSearch } from './search.js';

/** Shared production authorization: refs never authorize a pointer without its currently listed chat and live history. */
export function findVoiceTarget(chats: Pick<Chats, 'rows'>, search: Pick<MessageSearch, 'quotable'>,
  attachments: Pick<Attachments, 'row'>, block: Pick<ChatBlock, 'status'>, chatRef: string, messageRef: string): { expiresAt: number | null } | null {
  const row = chats.rows().find((row) => row.ref === chatRef);
  if (!row) return null;
  // Accepted direct chats remain listed when blocked. Use the existing converged block policy, failing closed if unknown.
  if (row.kind === 'direct') {
    const status = block.status(chatRef);
    if (!status.known || status.blocked) return null;
  }
  const message = search.quotable(chatRef, messageRef);
  const file = message ? attachments.row(messageRef) : null;
  return message && file?.voice && (!message.outgoing || file.state === 'sent') ? { expiresAt: message.expiresAt } : null;
}

/** Opaque refs and bounded state only. No media bytes, paths, keys, credentials or network authority cross. */
/** `locked` (MSGR-33.11-DESKTOP): playing a note of a LOCKED chat is refused whole, before anything is opened. */
export function voiceBoundary(voice: () => VoicePlayback, locked: (chatRef: string) => boolean = () => false)
  : CapabilityHandlersFor<'voice.play' | 'voice.pause' | 'voice.setSpeed' | 'voice.stop' | 'voice.status'> {
  return Object.freeze({
    'voice.play': ({ chatRef, messageRef }: { chatRef: string; messageRef: string }) => {
      if (locked(chatRef)) throw new Error('voice refused');
      return voice().play(chatRef, messageRef);
    },
    'voice.pause': ({ messageRef }: { messageRef: string }) => voice().pause(messageRef),
    'voice.setSpeed': ({ messageRef, rate }: { messageRef: string; rate: number }) => voice().setSpeed(messageRef, rate),
    'voice.stop': () => voice().stop(),
    'voice.status': ({ revision }: { revision: number }) => voice().status(revision),
  });
}
