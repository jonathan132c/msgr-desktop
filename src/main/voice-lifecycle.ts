import type { MediaProtection } from './media-protection.js';
import type { VoicePlayback } from './voice-playback.js';

/** Effects around the ONE existing policy. bindWindow/bindScreenLock drive this wrapper, never a second policy. */
export function voiceProtection(policy: MediaProtection, voice: Pick<VoicePlayback, 'protect'>): MediaProtection {
  return Object.freeze({
    ...policy,
    windowHidden: (hidden: boolean) => { policy.windowHidden(hidden); if (!policy.revealAllowed()) voice.protect(); },
    screenLocked: (locked: boolean) => { policy.screenLocked(locked); if (!policy.revealAllowed()) voice.protect(); },
  });
}
