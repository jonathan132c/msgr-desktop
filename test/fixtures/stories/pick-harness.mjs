// TEST BUILD ONLY (MSGR-23.21-DESKTOP): picking a story photo / video through the PRODUCTION path, composed as main.ts composes it:
// the production dispatcher (security.ts dispatchCapability) -> story-media-pick.ts createStoryPick -> attachment-ports.ts readPicked (the REAL
// file system: the user's file is written under the attachments fixture's directory) -> media-decoder.ts over media-worker.ts prepareMedia
// (the isolated worker's own code, behind inProcessMedia's structured-clone channel) / story-video.ts createStoryVideo over
// fixtures/stories/video-host.mjs's controlled host channel (the duration probe) -> attachments.ts begin / append / pinStory over the
// attachments fixture's encrypted store. FAKES, only at the edges: the OS file dialog (`dialog.path` is what the user chose, `dialog.filters` the
// filter each call asked for, `dialog.count` the dialogs opened) and the playback host (its `state.length` is the duration the host reports).
// Read through the module namespace, so this fixture loads on a pre-fix base (no story-media-pick module) for the retained red run: a missing
// service makes every call throw, a failure by assertion / error rather than by a failed import.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { readPicked } from '../../../dist/main/attachment-ports.js';
import { dispatchCapability } from '../../../dist/main/security.js';
import { entrypoint } from '../messages/harness.mjs';
import { fakeVideoHost } from './video-host.mjs';

const pickModule = await import('../../../dist/main/story-media-pick.js').catch(() => ({}));

/**
 * `a` = an attachmentsFixture(); `host` = a fakeVideoHost() (default: ready, 9 s); `released` = what main.ts wires to the poster's forgetMedia
 * (MSGR-11.279-DESKTOP nit 2): the REQUIRED `released` port is always passed, and every ref it was told is in `staged.released`.
 */
export function pickHarness(a, { host = fakeVideoHost(), released = null } = {}) {
  const dialog = { path: null, filters: [], count: 0, beforeReturn: null };
  const dialogs = { pick: async (filter) => { dialog.count++; dialog.filters.push(filter); await dialog.beforeReturn?.(); return dialog.path; }, saveTo: async () => null };
  // The pick service's only door to the staging slots, counted: what it staged, pinned and released (the real attachments.ts behind it).
  const staged = { begins: 0, appended: [], pins: [], releases: [], released: [] };
  const attachments = { begin: (file) => { staged.begins++; return a.attachments.begin(file); },
    append: (ref, bytes) => { staged.appended.push(Buffer.from(bytes)); return a.attachments.append(ref, bytes); },
    pinStory: (ref) => { staged.pins.push(ref); return a.attachments.pinStory(ref); }, releaseStory: (ref) => { staged.releases.push(ref); return a.attachments.releaseStory(ref); } };
  const service = pickModule.createStoryPick?.({ dialogs: () => dialogs, read: (path) => readPicked(path), attachments: () => attachments, media: a.media,
    video: () => host.video, released: (ref) => { staged.released.push(ref); released?.(ref); }, allowed: () => a.protection.revealAllowed(), store: () => a.h.store() }) ?? null;
  const call = (channel, payload = {}) => {
    if (!service) throw new Error('fixture: this base has no story pick service');
    return dispatchCapability(service.handlers, { senderUrl: entrypoint, entrypoint, channel, payload });
  };
  /** The user's file on disk. */
  const file = async (name, bytes) => { const path = a.userFile(name); await mkdir(dirname(path), { recursive: true }); await writeFile(path, bytes); return path; };
  /** The user chooses `bytes` as `name` in the OS dialog: stories.pickMedia {kind} through the dispatcher. */
  const pick = async (kind, bytes, name = kind === 'photo' ? 'photo.jpg' : 'clip.mp4') => { dialog.path = await file(name, bytes); return call('stories.pickMedia', { kind }); };
  return { service, dialog, host, staged, call, file, pick, preview: (ref) => call('stories.mediaPreview', { ref }), drop: (ref) => call('stories.dropMedia', { ref }) };
}
