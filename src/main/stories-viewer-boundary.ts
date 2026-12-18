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
 *   - stories.video {storyRef} -> {state, duration, width, height} / stories.frame {storyRef, after} -> {state, seq, position, width, height, rgba}
 *     / stories.playback {storyRef, action} -> {done, paused, muted} (MSGR-23.25-DESKTOP): a video story's private playback. Only a DECODED
 *     frame of the playback host crosses (bounded RGBA bytes, a state word otherwise); the sealed bytes and the compressed plaintext never
 *     do. The frame answer is a COPY of main's latest frame slot. RESIDUAL: that copy travels as an IPC value main cannot zero after
 *     ipcMain.handle returns, so it is garbage-collected, not zeroed (as the declined group-story base64 residual).
 * An unknown story ref refuses the whole call ('stories refused', no detail). Without a service (unlinked) every call answers
 * the empty form. Nothing logs.
 */
const notFound = Object.freeze({ schemaVersion: 1, found: false, storyRef: '', kind: '', body: '', background: '', font: '', caption: '', subtitle: '',
  position: 0, total: 0, duration: 0, hasLink: false, viewed: false, chatRef: '', replyName: '', canReply: false });
const refused = () => new Error('stories refused');

export function storyViewerBoundary(service: () => StoryViewer | null)
  : CapabilityHandlersFor<'stories.open' | 'stories.view' | 'stories.markViewed' | 'stories.media' | 'stories.openLink' | 'stories.reply' | 'stories.react'
    | 'stories.video' | 'stories.frame' | 'stories.playback'> {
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
    'stories.video': async ({ storyRef }) => {
      const s = service();
      const a = s ? await guard(() => s.video(storyRef)) : null;
      if (!a || a.state !== 'ready') return { schemaVersion: 1, state: a?.state ?? 'none', duration: 0, width: 0, height: 0 };
      return { schemaVersion: 1, state: 'ready', duration: a.duration, width: a.width, height: a.height };
    },
    'stories.frame': async ({ storyRef, after }) => {
      const s = service();
      const f = s ? await guard(() => s.frame(storyRef, after)) : null;
      if (!f || f.state !== 'frame') return { schemaVersion: 1, state: f?.state ?? 'none', seq: 0, position: 0, width: 0, height: 0, rgba: new Uint8Array(0) };
      return { schemaVersion: 1, state: 'frame', seq: f.seq, position: f.position, width: f.width, height: f.height, rgba: Uint8Array.from(f.rgba) };
    },
    'stories.playback': async ({ storyRef, action }) => {
      const s = service();
      const p = s ? await guard(() => s.playback(storyRef, action as 'play' | 'pause' | 'mute' | 'unmute' | 'stop')) : null;
      return { schemaVersion: 1, done: p?.done ?? false, paused: p?.paused ?? false, muted: p?.muted ?? false };
    },
  });
}
