import { chatMuteBoundary } from './chat-mute-boundary.js';
import { createChatMute, type ChatMute, type ChatMutePorts } from './chat-mute-service.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * MSGR-16.7-DESKTOP: the ONE composition of chat mute, called by main.ts and by the test harness alike (so no test duplicates the wiring): the
 * service over the account-sync lane (chat-mute-service.ts), its two capability handlers (chats.mute / chats.setMute) and `notify`, the
 * read-at-alert-time rule that message-notify.ts, reaction-notify.ts and chats-boundary.ts all ask. `applied` runs once after a mute is APPLIED
 * on this computer (main.ts: notes.muted(ref), which closes that chat's live notifications and pending in-window items).
 */
export interface ChatMuteComposed {
  readonly service: ChatMute;
  readonly notify: ChatMute['notify'];
  readonly boundary: CapabilityHandlersFor<'chats.mute' | 'chats.setMute'>;
}
export function composeChatMute(deps: ChatMutePorts & { applied(ref: string): void }): ChatMuteComposed {
  const service = createChatMute(deps);
  return Object.freeze({ service, notify: service.notify, boundary: chatMuteBoundary(() => service, deps.now, deps.applied) });
}
