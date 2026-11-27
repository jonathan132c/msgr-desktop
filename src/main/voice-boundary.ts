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
  // MSGR-14.13-DESKTOP: this computer's own sent note plays as a received one does (same live / listed / unblocked rules).
  return message && attachments.row(messageRef)?.voice ? { expiresAt: message.expiresAt } : null;
}

/** Opaque refs and bounded state only. No media bytes, paths, keys, credentials or network authority cross. */
export function voiceBoundary(voice: () => VoicePlayback): CapabilityHandlersFor<'voice.play' | 'voice.pause' | 'voice.setSpeed' | 'voice.stop' | 'voice.status'> {
  return Object.freeze({
    'voice.play': ({ chatRef, messageRef }: { chatRef: string; messageRef: string }) => voice().play(chatRef, messageRef),
    'voice.pause': ({ messageRef }: { messageRef: string }) => voice().pause(messageRef),
    'voice.setSpeed': ({ messageRef, rate }: { messageRef: string; rate: number }) => voice().setSpeed(messageRef, rate),
    'voice.stop': () => voice().stop(),
    'voice.status': ({ revision }: { revision: number }) => voice().status(revision),
  });
}
