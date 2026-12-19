// TEST BUILD ONLY (MSGR-23.13-DESKTOP): the production story viewer (stories-viewer.ts + stories-viewer-boundary.ts) behind the
// production dispatcher (security.ts dispatchCapability), over the production stories.ts of fixtures/stories/state.mjs (its
// in-memory store and controlled clock). FAKES: the attachment download (the bytes it answers, or a transport failure), the
// isolated media worker's view() (a fixed rendition, or a crash), the window media protection, the OS opener and the monotonic
// clock. Every fake call is recorded so a test can prove what was (not) reached; no wait here is a fixed sleep.
import { createHash, randomBytes } from 'node:crypto';
import { encodeFileValue, sealChunked } from '../../../dist/main/attachments-codec.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import { storyLifetimeMs } from '../../../dist/main/stories.js';
import { createStoryViewer } from '../../../dist/main/stories-viewer.js';
import { storyViewerBoundary } from '../../../dist/main/stories-viewer-boundary.js';
import { storyState } from './state.mjs';
import { mp4 } from './mp4.mjs';
import { fakeVideoHost } from './video-host.mjs';

export const entry = 'file:///app/dist/renderer/index.html';
export const pngHead = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** One sealed attachment: its plaintext (a PNG signature + a canary), the sealed bytes and its pointer (digest of `digestOf`). */
export function sealedPhoto({ contentType = 'image/png', duration = null, digestOf, body = null } = {}) {
  const key = randomBytes(32), nonce = randomBytes(12), plain = body ?? Buffer.concat([pngHead, Buffer.from('quartz-photo-plaintext-canary')]);
  const sealed = sealChunked(key, nonce, plain);
  const digest = createHash('sha256').update(digestOf ?? sealed).digest();
  const pointer = encodeFileValue({ attachmentId: '0f1e2d3c-4b5a-4968-8776-655443322110', contentType, digest, key, nonce, size: plain.length, viewOnce: false,
    fileName: null, width: null, height: null, duration });
  return { plain, sealed, pointer };
}
/** MSGR-23.25: one sealed VIDEO story attachment: the structurally valid MP4 (fixtures/stories/mp4.mjs; `body` overrides its plaintext), the pointer's duration 12 s. */
export const sealedVideo = ({ duration = 12_000, digestOf, body = mp4() } = {}) => ({ ...sealedPhoto({ contentType: 'video/mp4', duration, digestOf, body }), mp4: body });
/** A stored story record as stories.ts writes it: text by default, else the given attachment pointer. */
export const stored = ({ authorAci, timestamp, groupId = null, viewed = false, body = 'quartz-story-canary', background = '#3E6B14', font = 'display',
  attachment = null, caption = null, link = null }) => ({ authorAci, timestamp, groupId, text: attachment ? null : { body, background, font },
  attachment, caption, link, receivedAt: timestamp, expiresAt: timestamp + storyLifetimeMs, viewed });

/** The viewer composed as main.ts composes it, plus the dispatcher-backed `call` and the recorded fakes. */
export function viewerState({ seed = [], now, members = () => [], titles, sealed = null, view, reveal = () => true, video = {}, wrapVideo = (v) => v, download = null } = {}) {
  const state = storyState({ seed, now, titles });
  const downloads = [], views = [], opened = [], fakes = { transport: false, monotonic: 0, openFails: false, viewFails: false };
  const host = fakeVideoHost(video); // MSGR-23.25: the production story-video.ts controller over a fake playback host channel
  const viewer = createStoryViewer({ stories: () => state.stories, now: () => state.clock.now, members, video: wrapVideo(host.video),
    // `download` (MSGR-23.25) replaces the canned bytes with a port that goes further, e.g. the production attachment routes over a fake relay.
    download: async (attachmentId, size, signal) => { downloads.push({ attachmentId, size }); if (download) return download(attachmentId, size, signal);
      if (fakes.transport || !sealed) throw new Error('controlled transport failure'); return Buffer.from(sealed); },
    media: { view: async (bytes) => {
      views.push(Buffer.from(bytes));
      if (fakes.viewFails) throw new Error('controlled worker crash');
      return view ? view(bytes) : { ok: true, view: { width: 2, height: 1, rgba: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]) } };
    } },
    allowed: () => reveal(), open: async (url) => { opened.push(url); if (fakes.openFails) throw new Error('controlled open failure'); }, monotonic: () => fakes.monotonic });
  let present = true;
  const handlers = Object.freeze({ ...storyViewerBoundary(() => (present ? viewer : null)) });
  const call = (channel, payload) => dispatchCapability(handlers, { senderUrl: entry, entrypoint: entry, channel, payload });
  return { ...state, viewer, call, downloads, views, opened, fakes, host, unlink: () => { present = false; } };
}
