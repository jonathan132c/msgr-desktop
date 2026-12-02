import { isUint8Array } from 'node:util/types';
import type { MediaThumb } from './media-decoder.js';

export const storyVideoProtocol = 'msgr-story-video/1';
export const storyVideoEdge = 700;
export const storyVideoIdleMs = 750;
const storyVideoReplyMs = 10_000;
export const maxStoryDuration = 86_400_000;
export type StoryVideoControl = Readonly<{ muted: boolean; paused: boolean }>;
export type StoryVideoFrame = MediaThumb & Readonly<{ duration: number; position: number }>;
export interface StoryVideoChannel {
  post(value: object): void;
  onMessage(fn: (value: unknown) => void): void;
  onFailure(fn: () => void): void;
  stop(): void;
}
export interface StoryVideo {
  frame(control: StoryVideoControl): Promise<StoryVideoFrame | null>;
  keepAlive(): boolean;
  stop(): void;
}

/** One private port, one request in flight and one deadline, including while waiting for the host to load. */
export function createStoryVideo(channel: StoryVideoChannel, bytes: Buffer,
  timer: (fn: () => void, ms: number) => () => void): StoryVideo {
  let input: ArrayBuffer | null = new ArrayBuffer(bytes.length);
  new Uint8Array(input).set(bytes);
  let dead = false, sequence = 0, cancel: (() => void) | undefined, cancelReply: (() => void) | undefined;
  let pending: ((frame: StoryVideoFrame | null) => void) | null = null;
  const stop = () => {
    if (dead) return;
    dead = true;
    cancel?.();
    cancelReply?.();
    if (input) new Uint8Array(input).fill(0);
    input = null;
    pending?.(null); pending = null;
    channel.stop();
  };
  const arm = () => { cancel?.(); cancel = timer(stop, storyVideoIdleMs); };
  channel.onFailure(stop);
  channel.onMessage((value) => {
    if (!value || typeof value !== 'object') { stop(); return; }
    const { v, id, width, height, rgba, duration, position } = value as Record<string, unknown>;
    const pixels = isUint8Array(rgba) ? rgba : null;
    if (dead || !pending) { pixels?.fill(0); return; }
    const valid = v === storyVideoProtocol && id === sequence && Object.keys(value).length === 7
      && typeof width === 'number' && Number.isInteger(width) && width > 0 && width <= storyVideoEdge
      && typeof height === 'number' && Number.isInteger(height) && height > 0 && height <= storyVideoEdge
      && typeof duration === 'number' && Number.isInteger(duration) && duration > 0 && duration <= maxStoryDuration
      && typeof position === 'number' && Number.isInteger(position) && position >= 0 && position <= duration
      && pixels && pixels.length === width * height * 4;
    if (!valid) { pixels?.fill(0); stop(); return; }
    const done = pending;
    pending = null;
    cancelReply?.(); cancelReply = undefined;
    done({ width, height, rgba: pixels, duration, position });
  });
  arm();
  return Object.freeze({
    stop,
    keepAlive: () => { if (dead) return false; arm(); return true; },
    frame: (control: StoryVideoControl) => {
      if (dead || pending) return Promise.resolve(null);
      return new Promise<StoryVideoFrame | null>((resolve) => {
        pending = resolve;
        arm();
        cancelReply = timer(stop, storyVideoReplyMs);
        const data = input;
        try {
          channel.post({ v: storyVideoProtocol, id: ++sequence, ...control, ...(data ? { bytes: data } : {}) });
        } catch { stop(); } finally {
          if (data?.byteLength) new Uint8Array(data).fill(0);
          input = null;
        }
      });
    },
  });
}
