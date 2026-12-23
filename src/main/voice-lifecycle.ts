import type { MediaProtection } from './media-protection.js';

/** Effects around the ONE existing policy. bindWindow/bindScreenLock drive this wrapper, never a second policy. */
export function voiceProtection(policy: MediaProtection, voice: { protect(): void }): MediaProtection {
  return Object.freeze({
    ...policy,
    windowHidden: (hidden: boolean) => { policy.windowHidden(hidden); if (!policy.revealAllowed()) voice.protect(); },
    screenLocked: (locked: boolean) => { policy.screenLocked(locked); if (!policy.revealAllowed()) voice.protect(); },
    appLocked: (locked: boolean) => { policy.appLocked(locked); if (!policy.revealAllowed()) voice.protect(); }, // MSGR-16.2-DESKTOP: the app lock protects like a screen lock
  });
}
