import type { CapabilityHandlersFor } from './security.js';
import type { StoryViewer } from './stories-viewer.js';

/**
 * The story viewer capabilities (MSGR-23.13-DESKTOP; shapes and bounds in stories-security.ts), reached only through
 * dispatchCapability(). Opaque refs and display strings only: no aci, group id, timestamp, attachment pointer, key or URL
 * crosses either way.
 *   - stories.open {ref} / stories.view {ref, index}: found: false (empty fields) for a row or index the list no longer has.
 *   - stories.markViewed {storyRef} -> {done}: the local viewed flag (stories.ts markViewed); nothing is sent to anyone.
 *   - stories.media {storyRef} -> {state, width, height, rgba}: pixels only for `ready`; every other state carries none, and the
 *     answered RGBA buffer is zeroed once encoded.
 *   - stories.openLink {storyRef} -> {opened}.
 *   - stories.reply {storyRef, text} / stories.react {storyRef, emoji} -> {state queued | waiting | held | unsupported | unavailable}
 *     (MSGR-23.7-DESKTOP): the ONLY sending channels here; each is ONE 1:1 envelope to the story's author (story-reply.ts), never the group.
 * An unknown story ref refuses the whole call ('stories refused', no detail). Without a service (unlinked) every call answers
 * the empty form. Nothing logs.
 */
const notFound = Object.freeze({ schemaVersion: 1, found: false, storyRef: '', kind: '', body: '', background: '', font: '', caption: '', subtitle: '',
  position: 0, total: 0, duration: 0, hasLink: false, viewed: false, chatRef: '', replyName: '', canReply: false });
const refused = () => new Error('stories refused');

export function storyViewerBoundary(service: () => StoryViewer | null)
  : CapabilityHandlersFor<'stories.open' | 'stories.view' | 'stories.markViewed' | 'stories.media' | 'stories.openLink' | 'stories.reply' | 'stories.react'> {
  const guard = async <T>(work: () => Promise<T> | T): Promise<T> => { try { return await work(); } catch { throw refused(); } };
  return Object.freeze({
    'stories.open': ({ ref }) => {
      const row = service()?.open(ref) ?? null;
      return row ? { schemaVersion: 1, found: true, name: row.name, count: row.count, start: row.start } : { schemaVersion: 1, found: false, name: '', count: 0, start: 0 };
    },
    'stories.view': ({ ref, index }) => {
      const story = service()?.view(ref, index) ?? null;
      return story ? { schemaVersion: 1, found: true, ...story } : { ...notFound };
    },
    'stories.markViewed': async ({ storyRef }) => {
      const s = service();
      return { schemaVersion: 1, done: s ? await guard(() => s.markViewed(storyRef)) : false };
    },
    'stories.media': async ({ storyRef }) => {
      const s = service();
      const answer = s ? await guard(() => s.media(storyRef)) : null;
      if (!answer || answer.state !== 'ready' || !answer.view) return { schemaVersion: 1, state: answer?.state ?? 'none', width: 0, height: 0, rgba: '' };
      const { width, height, rgba } = answer.view;
      const encoded = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength).toString('base64');
      rgba.fill(0);
      return { schemaVersion: 1, state: 'ready', width, height, rgba: encoded };
    },
    'stories.openLink': async ({ storyRef }) => {
      const s = service();
      return { schemaVersion: 1, opened: s ? await guard(() => s.openLink(storyRef)) : false };
    },
    // MSGR-23.7-DESKTOP: the only two channels that send; one 1:1 envelope to the author, only on an explicit Enter / click. No service = unavailable.
    'stories.reply': async ({ storyRef, text }) => {
      const s = service();
      return { schemaVersion: 1, state: s ? await guard(() => s.reply(storyRef, text)) : 'unavailable' };
    },
    'stories.react': async ({ storyRef, emoji }) => {
      const s = service();
      return { schemaVersion: 1, state: s ? await guard(() => s.react(storyRef, emoji)) : 'unavailable' };
    },
  });
}
