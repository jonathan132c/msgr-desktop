import type { CapabilityHandlersFor } from './security.js';
import type { StoryPoster } from './stories-post.js';
import { storyMediaKinds, storyMediaNote, storyPostFailedNote, type StoryMediaKind } from './stories-security.js';
import type { StoryMedia } from './story-media.js';

/**
 * The photo / video story capabilities (MSGR-23.21-DESKTOP), reached only through dispatchCapability(). The renderer never names a file:
 *   - stories.pickMedia {kind: photo | video} -> {state, kind, ref, note, width, height, rgba, seconds}: the MAIN process opens the OS
 *     dialog, reads the file there and checks it (story-media.ts: the MSGR-14.20 Exif / GPS strip for a photo, the worker's container
 *     probe and the 30-second limit for a video). The answer is a state word, an opaque per-pick ref (only on `picked`), the main
 *     process's own refusal copy (stories-security.ts storyMediaNote: 'Videos can be up to 30 seconds' for a long video), a picked
 *     photo's <= 160 px sanitized thumbnail pixels (width / height / base64 RGBA, 0 / 0 / '' otherwise) and a video's whole seconds.
 *     No path, file name, byte, pointer or key crosses. A cancelled dialog is `cancelled`; no service (unlinked) is `unavailable`.
 *   - stories.discardMedia {ref} -> {done}: drops the held media the ref names (its bytes zeroed); an unknown ref is done: false.
 *   - stories.postMedia {media, caption, audience} -> {state posted | failed | refused | unavailable, note}: posts the held media as ONE
 *     story through stories-post.ts postMedia (which re-validates the input whole); `note` is the failure copy on `failed`, else ''.
 * stories-boundary.ts's exports stay exactly {maxListedStories, storiesBoundary}. Nothing here logs.
 */
const refused = () => new Error('story media refused');

export function storyMediaBoundary(media: () => StoryMedia | null, poster: () => StoryPoster | null):
  CapabilityHandlersFor<'stories.pickMedia' | 'stories.discardMedia' | 'stories.postMedia'> {
  return Object.freeze({
    'stories.pickMedia': async ({ kind }) => {
      if (!(storyMediaKinds as readonly unknown[]).includes(kind)) throw refused();
      const k = kind as StoryMediaKind, service = media();
      const picked = service ? await service.pick(k) : null, state = picked?.state ?? 'unavailable';
      const thumb = state === 'picked' && picked ? picked.thumb : null;
      try {
        return { schemaVersion: 1, state, kind: k, ref: state === 'picked' && picked ? picked.ref : '', note: storyMediaNote(k, state) ?? '',
          width: thumb?.width ?? 0, height: thumb?.height ?? 0, rgba: thumb ? Buffer.from(thumb.rgba.buffer, thumb.rgba.byteOffset, thumb.rgba.length).toString('base64') : '',
          seconds: state === 'picked' && picked ? picked.seconds : 0 };
      } finally { thumb?.rgba.fill(0); }
    },
    'stories.discardMedia': ({ ref }) => ({ schemaVersion: 1, done: media()?.discard(ref) ?? false }),
    'stories.postMedia': async ({ media: ref, caption, audience }) => {
      const p = poster(), state = p ? await p.postMedia({ media: ref, caption, audience }) : 'unavailable';
      return { schemaVersion: 1, state, note: state === 'failed' ? storyPostFailedNote : '' };
    },
  });
}
