import type { DeviceStore } from './device-store.js';
import { thumbEdge, type MediaThumb } from './media-decoder.js';

/**
 * The image side of attachments.ts (MSGR-14.20-DESKTOP): the bound on a buffered image, the send states an image the worker
 * would not sanitize ends in, and the sealed thumbnail record. A thumbnail is stored ONLY as one record of the encrypted
 * store's per-record `inbox` namespace, inbox/attachment-thumb/<messageRef> msgr-attachment-thumb/1 {format, width, height
 * (the sanitized image's), thumbWidth, thumbHeight, rgba (standard base64)}: never a file, never plaintext at rest; it goes
 * with the store by the one wipe. An off-schema record reads as no thumbnail's worth of trust: it throws (fail closed).
 */
/** The largest image buffered whole for sanitizing (32 MiB of plaintext); a bigger JPEG/PNG is refused, never sent unsanitized. */
export const maxImageBytes = 32 * 1_048_576;
export type ImageRefusal = 'image-too-large' | 'image-unsupported' | 'image-malformed';
export const thumbNamespace = 'inbox' as const, thumbFormat = 'msgr-attachment-thumb/1';
export const thumbRecordId = (messageRef: string) => `attachment-thumb/${messageRef}`;
export type ThumbRecord = Readonly<{ width: number; height: number; thumb: MediaThumb }>;

const dim = (v: unknown, max: number) => Number.isSafeInteger(v) && (v as number) > 0 && (v as number) <= max;
/** The stored thumbnail of `messageRef`; null when none (or MSGR-13.7-DESKTOP's null tombstone: its chat deleted on this device); throws on an off-schema record. */
export function readThumb(store: Pick<DeviceStore, 'get'>, messageRef: string): ThumbRecord | null {
  const v = store.get(thumbNamespace, thumbRecordId(messageRef)) as Record<string, unknown> | undefined | null;
  if (v === undefined || v === null) return null;
  if (typeof v !== 'object' || v === null || v.format !== thumbFormat || !dim(v.width, 0x7fffffff) || !dim(v.height, 0x7fffffff)
    || !dim(v.thumbWidth, thumbEdge) || !dim(v.thumbHeight, thumbEdge) || typeof v.rgba !== 'string') throw new Error('thumbnail record unreadable');
  const rgba = Buffer.from(v.rgba, 'base64');
  if (rgba.length !== (v.thumbWidth as number) * (v.thumbHeight as number) * 4) throw new Error('thumbnail record unreadable');
  return { width: v.width as number, height: v.height as number, thumb: { width: v.thumbWidth as number, height: v.thumbHeight as number, rgba } };
}
/** Seals the thumbnail record for `messageRef` (the caller moves its revision). */
export function writeThumb(store: Pick<DeviceStore, 'put'>, messageRef: string, t: ThumbRecord): Promise<void> {
  return store.put(thumbNamespace, thumbRecordId(messageRef), { format: thumbFormat, width: t.width, height: t.height, thumbWidth: t.thumb.width,
    thumbHeight: t.thumb.height, rgba: Buffer.from(t.thumb.rgba.buffer, t.thumb.rgba.byteOffset, t.thumb.rgba.length).toString('base64') });
}
