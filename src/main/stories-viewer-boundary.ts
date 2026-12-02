import type { ChatMember } from './chats.js';
import { allowedLinkUrl } from './links.js';
import type { CapabilityHandlersFor } from './security.js';
import { storyMedia, storyMediaKind } from './story-media.js';
import { maxStoryDuration, type StoryVideo } from './story-video.js';
import { storyAge, storyRecordId, type Stories, type StoryViewerRow, type StoredStory } from './stories.js';

type ViewerCapability = 'stories.open' | 'stories.story' | 'stories.view' | 'stories.media' | 'stories.openLink' | 'stories.chat';
type Selection = { readonly service: Stories; readonly ref: string; row: StoryViewerRow; keys: readonly string[] };
type Target = { readonly selection: Selection; readonly index: number; readonly hasMedia: boolean; exposed: boolean; revoked: boolean };
type StartingVideo = { ready?: boolean };
const key = (entry: StoredStory) => storyRecordId(entry.authorAci, entry.timestamp);
const refused = () => new Error('stories viewer refused');
const durationOf = (pointer: StoredStory['attachment']) => {
  const duration = pointer?.duration;
  return typeof duration === 'number' && Number.isSafeInteger(duration) && duration > 0 && duration <= maxStoryDuration ? duration : 0;
};
const storedLink = (entry: StoredStory) => entry.link === null ? null : allowedLinkUrl(entry.link);
const emptyMedia = (state: string) => ({ schemaVersion: 1, state, width: 0, height: 0, rgba: '', duration: 0, position: 0 });

export function storiesViewerBoundary(ports: Readonly<{
  service(): Stories | null;
  members(): readonly ChatMember[];
  allowed(): boolean;
  media: ReturnType<typeof storyMedia>;
  video(bytes: Buffer): StoryVideo;
  openLink(url: string): Promise<boolean>;
  revokePixels?(): void;
  playbackNow?(): number;
}>) {
  let selection: Selection | null = null, target: Target | null = null, output: StoryVideo | null = null;
  let abort: AbortController | null = null, work = 0;
  let starting: StartingVideo | null = null;
  let pausedMute: boolean | null = null;
  let ending: { position: number; duration: number; at: number; paused: boolean } | null = null;
  const playbackNow = ports.playbackNow ?? (() => performance.now());
  const canReveal = (selected: Target) => !selected.hasMedia || (!selected.revoked && ports.allowed());
  const stopMedia = () => {
    abort?.abort(); abort = null;
    output?.stop(); output = null;
    starting = null;
    pausedMute = null;
    ending = null;
  };
  const protect = () => {
    stopMedia();
    if (target?.hasMedia && !target.revoked) {
      target.exposed = false;
      target.revoked = true;
      ports.revokePixels?.();
    }
  };
  const close = () => { stopMedia(); target = null; selection = null; };
  const invalidate = () => {
    const notify = target && !target.revoked;
    close();
    if (notify) ports.revokePixels?.();
  };
  const lookup = (active: Selection, index: number) => {
    if (active.service !== ports.service()) return null;
    const live = active.row.current(index) ? active.row : active.service.viewerRow(active.ref);
    const entry = live?.entries[index];
    if (live?.owner !== active.row.owner || !entry || key(entry) !== active.keys[index]) return null;
    // Every previously bound slot must keep its identity before new slots can be appended.
    if (live !== active.row && !active.keys.every((bound, i) => {
      const candidate = live.entries[i];
      return candidate && key(candidate) === bound;
    })) return null;
    active.row = live;
    return { live, entry };
  };
  const revalidate = () => { if (target && !lookup(target.selection, target.index)) invalidate(); };
  const current = (ref: string, index: number) => {
    if (!target || selection?.ref !== ref || target.index !== index) throw refused();
    const story = lookup(target.selection, index);
    if (!story) { invalidate(); throw refused(); }
    return { ...story, target };
  };
  const handlers: CapabilityHandlersFor<ViewerCapability> = Object.freeze({
    'stories.open': ({ ref, index }) => {
      close();
      const service = ports.service(), row = ref && service?.viewerRow(ref);
      if (!service || !row) return { schemaVersion: 1, count: 0, index: 0 };
      const first = row.entries.findIndex((entry) => !entry.viewed);
      const start = index === -2 ? row.entries.length - 1 : index === -1 ? Math.max(0, first) : index;
      if (start >= row.entries.length) return { schemaVersion: 1, count: 0, index: 0 };
      selection = { service, ref, row, keys: row.entries.map(key) };
      return { schemaVersion: 1, count: row.entries.length, index: start };
    },
    'stories.story': ({ ref, index }) => {
      if (!selection || selection.ref !== ref) throw refused();
      const story = lookup(selection, index);
      if (!story) { invalidate(); throw refused(); }
      if (target?.index !== index) {
        stopMedia();
        const hasMedia = story.entry.attachment !== null;
        target = { selection, index, hasMedia, exposed: !hasMedia, revoked: false };
      }
      const { live, entry } = story;
      if (live.entries.length > selection.keys.length) selection.keys = live.entries.map(key);
      const kind = storyMediaKind(entry.attachment);
      const reveal = canReveal(target);
      return { schemaVersion: 1, name: live.name.slice(0, 4096), age: storyAge(live.now() - Math.min(entry.timestamp, entry.receivedAt)),
        count: live.entries.length, viewed: live.viewed, kind,
        text: entry.text?.body ?? '', font: entry.text?.font ?? '', background: entry.text?.background ?? '',
        caption: reveal ? entry.caption ?? '' : '', hasLink: reveal && storedLink(entry) !== null,
        duration: kind === 'video' ? durationOf(entry.attachment) : 0, reveal };
    },
    'stories.view': async ({ ref, index }) => {
      const { entry, target: shown } = current(ref, index);
      if (!shown.exposed) return { schemaVersion: 1, done: false };
      const done = await shown.selection.service.markViewed(entry.authorAci, entry.timestamp, () =>
        shown === target && shown.exposed && lookup(shown.selection, index) !== null);
      return { schemaVersion: 1, done };
    },
    'stories.media': async ({ ref, index, muted, paused }) => {
      const { entry, target: requested } = current(ref, index);
      if (!entry.attachment) return emptyMedia('decode');
      if (!canReveal(requested)) { protect(); return emptyMedia('protected'); }
      if (ending) {
        const at = playbackNow();
        const { duration } = ending;
        const position = Math.min(duration, ending.position + (ending.paused ? 0 : at - ending.at));
        ending = { position, duration, at, paused };
        return { ...emptyMedia('held-frame'), duration, position: Math.floor(position) };
      }
      if (abort || work >= 2) return emptyMedia('busy');
      const controller = new AbortController();
      abort = controller; work++;
      const stillCurrent = () => !controller.signal.aborted && requested === target && ports.allowed()
        && lookup(requested.selection, index) !== null;
      const pixels = (frame: { width: number; height: number; rgba: Uint8Array }, state: 'photo' | 'video', duration = 0, position = 0) => {
        try {
          if (!stillCurrent()) {
            if (state === 'video' && requested === target && !controller.signal.aborted) invalidate();
            return emptyMedia('protected');
          }
          requested.exposed = true;
          return { schemaVersion: 1, state, width: frame.width, height: frame.height, rgba: Buffer.from(frame.rgba.buffer,
            frame.rgba.byteOffset, frame.rgba.byteLength).toString('base64'), duration, position };
        } finally { frame.rgba.fill(0); }
      };
      try {
        if (!output) {
          const result = await ports.media(entry.attachment, controller.signal, (bytes) => {
            if (!stillCurrent()) throw refused();
            return ports.video(bytes);
          });
          if (result.state === 'photo') return pixels(result.pixels, 'photo');
          if (result.state !== 'video') return stillCurrent() ? emptyMedia(result.state) : emptyMedia('protected');
          if (!stillCurrent()) { result.output.stop(); return emptyMedia('protected'); }
          output = result.output;
          // A slow Chromium start must not extend an abandoned viewer's lease. Polls renew the
          // 750 ms lease while the host loads, and a first frame has no audio until controls are polled.
          const load: StartingVideo = {};
          starting = load;
          void output.frame({ muted: true, paused: true }).catch(() => null).then((frame) => {
            if (starting === load) load.ready = frame !== null;
            frame?.rgba.fill(0);
          });
          return emptyMedia('busy');
        }
        const host = output;
        if (paused && pausedMute === muted && host.keepAlive()) return emptyMedia('paused');
        pausedMute = null;
        if (starting) {
          const alive = host.keepAlive();
          if (alive && starting.ready === undefined) return emptyMedia('busy');
          const ready = alive && starting.ready;
          starting = null;
          if (!ready) {
            output = null;
            host.stop();
            return emptyMedia(stillCurrent() ? 'decode' : 'protected');
          }
        }
        const frame = await host.frame({ muted, paused });
        if (!frame) {
          if (output === host) { output = null; host.stop(); }
          return emptyMedia(stillCurrent() ? 'decode' : 'protected');
        }
        const duration = durationOf(entry.attachment) || frame.duration;
        const position = Math.min(duration, frame.position);
        const reply = pixels(frame, 'video', duration, position);
        if (reply.state === 'video' && (frame.position === frame.duration || position === duration)) {
          ending = { position, duration, at: playbackNow(), paused };
          output = null;
          host.stop();
        }
        if (paused && reply.state === 'video') pausedMute = muted;
        return reply;
      } finally {
        if (abort === controller) abort = null;
        work--;
      }
    },
    'stories.openLink': async ({ ref, index }) => {
      const { entry, target: selected } = current(ref, index);
      if (!canReveal(selected)) throw refused();
      const url = storedLink(entry);
      if (!url) throw refused();
      return { schemaVersion: 1, opened: await ports.openLink(url) };
    },
    'stories.chat': ({ ref, index }) => {
      const { entry } = current(ref, index);
      const match = ports.members().find((member) => entry.groupId === null
        ? member.row.kind === 'direct' && member.aci === entry.authorAci
        : member.row.kind === 'group' && member.groupId === entry.groupId);
      return { schemaVersion: 1, ref: match?.row.ref ?? '' };
    },
  });
  return Object.freeze({ handlers, protect, revalidate, close: invalidate });
}
