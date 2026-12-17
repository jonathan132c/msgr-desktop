// TEST BUILD ONLY (MSGR-23.25-DESKTOP): a fake playback host CHANNEL for the production createStoryVideo (src/main/story-video.ts),
// standing where the private Chromium window's MessagePort stands. It records every command (a COPY of the bytes it was handed, taken
// the moment they were posted, since main zeroes its own copy afterwards) and answers by `mode`: ready | decode | crash | hang. A load
// starts the host muted and paused (story-video-media.js), so `paused` / `muted` say what the viewer's commands made of it.
// Controls inject what a real host would send: frame(), end(), fail(), raw() (any value at all, for the malformed / unsolicited /
// late cases). The deadline timer is injected too: `timers` are the pending deadlines and expire() fires the live one, so no test
// sleeps. Nothing here decodes anything.
//
// The controller exists only from MSGR-23.25 on: the pre-fix proof (prefix-red-msgr-23-25.mjs) overlays this file on a base that has no
// story-video.js, where the behaviour suites must go red by ASSERTION (an unknown channel, no host command), not by a failed import,
// so the import is optional and a missing controller is a stub the base's viewer never calls.
const story = await import('../../../dist/main/story-video.js').catch(() => null);
const storyVideoProtocol = story?.storyVideoProtocol ?? 'msgr-story-video/1';
const createStoryVideo = story?.createStoryVideo ?? (() => ({ load: async () => { throw new Error('no playback controller on this base'); }, frame: () => { throw new Error('no playback controller on this base'); },
  control: async () => { throw new Error('no playback controller on this base'); }, stop() {}, protect() {}, outcome: () => 'none' }));

export const duration = 9000;

export function fakeVideoHost({ mode = 'ready', size = { width: 2, height: 1 }, length = duration } = {}) {
  const hosts = [], commands = [], timers = [];
  const state = { mode, size, length };
  const make = () => {
    const h = { stopped: false, messageFn: null, failureFn: null, generation: 0, paused: false, muted: false, loads: 0 };
    const reply = (id, kind) => {
      const ok = kind === 'ready' || kind === 'ok';
      h.messageFn?.({ v: storyVideoProtocol, kind: 'reply', id, generation: h.generation, state: kind, duration: ok ? state.length : 0,
        width: ok ? state.size.width : 0, height: ok ? state.size.height : 0, paused: h.paused, muted: h.muted });
    };
    const channel = {
      post: (value) => {
        h.generation = value.generation;
        commands.push({ host: hosts.indexOf(h), command: value.command, bytes: value.bytes ? Buffer.from(value.bytes) : null, value });
        // Like story-video-media.js, every load starts muted and paused until the viewer says otherwise.
        if (value.command === 'load') { h.loads++; h.paused = true; h.muted = true; }
        if (state.mode === 'hang') return;
        if (value.command === 'load') {
          if (state.mode === 'crash') { queueMicrotask(() => h.failureFn?.()); return; }
          queueMicrotask(() => reply(value.id, state.mode === 'decode' ? 'decode' : 'ready'));
          return;
        }
        if (value.command === 'pause') h.paused = true;
        if (value.command === 'play') h.paused = false;
        if (value.command === 'mute') h.muted = true;
        if (value.command === 'unmute') h.muted = false;
        queueMicrotask(() => reply(value.id, 'ok'));
      },
      onMessage: (fn) => { h.messageFn = fn; },
      onFailure: (fn) => { h.failureFn = fn; },
      stop: () => { h.stopped = true; },
    };
    h.channel = channel;
    /** Posts one frame as the host would and returns the posted array (main keeps it as its slot, so a test can see it zeroed). */
    h.frame = (seq, rgba = [1, 2, 3, 4, 5, 6, 7, 8], { width = 2, height = 1, position = 100 } = {}) => {
      const bytes = Uint8Array.from(rgba);
      h.messageFn({ v: storyVideoProtocol, kind: 'frame', generation: h.generation, seq, position, width, height, rgba: bytes });
      return bytes;
    };
    h.end = () => h.messageFn({ v: storyVideoProtocol, kind: 'ended', generation: h.generation });
    h.fail = () => h.messageFn({ v: storyVideoProtocol, kind: 'failed', generation: h.generation });
    h.crash = () => h.failureFn?.();
    h.raw = (value) => h.messageFn(value);
    hosts.push(h);
    return channel;
  };
  const timer = (fn, ms) => { const t = { fn, ms, cancelled: false }; timers.push(t); return () => { t.cancelled = true; }; };
  const live = () => timers.filter((t) => !t.cancelled);
  const video = createStoryVideo({ host: make, timer });
  return { video, hosts, commands, timers, state, last: () => hosts[hosts.length - 1], live,
    /** The pending deadline fires (a hung host). */
    expire: () => { const t = live()[0]; if (!t) throw new Error('no pending deadline'); t.cancelled = true; t.fn(); } };
}
