import type { MediaProtection } from './media-protection.js';
import type { CapabilityHandlersFor } from './security.js';
import { viewOnceNote } from './view-once-security.js';
import type { ViewOnce } from './view-once.js';

/**
 * The view-once capabilities (MSGR-14.14-DESKTOP), reached only through dispatchCapability(). The message crosses ONLY as the
 * transcript's opaque 32-hex ref; no path, URL, attachment id, aci or key is accepted or returned, and every answer's words are
 * the main process's own closed copy (view-once-security.ts).
 *   - viewOnce.status {messageRef} -> {state, note}: unopened | consumed | refused | protected | transport | decrypt | none.
 *     Nothing is decrypted, decoded or consumed. '' is the protection-only form.
 *   - viewOnce.open {messageRef} -> {state, note, width, height, rgba}: ONE ask. The window media protection is consulted again
 *     after the service answered (a hide, lock or unlink at the last moment still sends no pixel) and the plaintext pixels are
 *     zeroed once encoded. `ready` is the rendition as raw RGBA (standard base64), every other state width 0, height 0, rgba ''.
 * The renderer (view-once.js) asks open only on a trusted Open activation; a retry is offered only for a state that consumed nothing.
 */
const none = (state: 'protected' | 'refused' | 'consumed' | 'transport' | 'decrypt' | 'failed' | 'none', reason = '') =>
  ({ schemaVersion: 1, state, note: viewOnceNote(state, reason), width: 0, height: 0, rgba: '' });
export function viewOnceBoundary(service: () => ViewOnce, protection: () => Pick<MediaProtection, 'revealAllowed'>, locked: (messageRef: string) => boolean = () => false):
  CapabilityHandlersFor<'viewOnce.status' | 'viewOnce.open'> {
  return Object.freeze({
    'viewOnce.status': ({ messageRef }: { messageRef: string }) => {
      const a = service().status(messageRef);
      return { schemaVersion: 1, state: a.state, note: viewOnceNote(a.state, a.reason) };
    },
    'viewOnce.open': async ({ messageRef }: { messageRef: string }) => {
      const a = await service().open(messageRef);
      const rgba = a.rgba;
      try {
        if (a.state !== 'ready' || !rgba) return none(a.state === 'ready' ? 'none' : a.state, a.reason);
        if (!protection().revealAllowed() || locked(messageRef)) return none('protected');
        return { schemaVersion: 1, state: 'ready' as const, note: viewOnceNote('ready'), width: a.width, height: a.height,
          rgba: Buffer.from(rgba.buffer, rgba.byteOffset, rgba.length).toString('base64') };
      } finally { rgba?.fill(0); }
    },
  });
}
