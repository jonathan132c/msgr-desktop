import { decodeFile, encodeFileValue, fitsCap, openChunked, sealedDigest, sealedLength } from './attachments-codec.js';
import type { Attachments } from './attachments.js';
import type { DeviceStore } from './device-store.js';
import { type Stories, type StoriesStore, storyLifetimeMs, storyMediaRef } from './stories.js';

type MediaUpload = NonNullable<Awaited<ReturnType<Attachments['storyUpload']>>>;
type StoryMediaAnswer = { schemaVersion: number; state: string; count: number; revision: number; mime: string; bytes: Uint8Array };

export function storyMedia(
  currentStore: () => DeviceStore | null,
  ownAci: () => string | null,
  stories: () => Stories,
  now: () => number,
) {
  let reading = false;
  return Object.freeze({
    async save(store: StoriesStore, author: string, timestamp: number, upload: MediaUpload): Promise<boolean> {
      const s = currentStore();
      if (!s || s !== store || ownAci() !== author || !stories().enabled()) return false;
      const id = storyMediaRef(author, timestamp);
      await s.putAttachment(id, upload.sealed);
      let published = false;
      try {
        published = await stories().saveOwn({ authorAci: author, timestamp, groupId: null, text: null,
          attachment: encodeFileValue(upload.file), caption: null, link: null,
          receivedAt: timestamp, expiresAt: timestamp + storyLifetimeMs, viewed: true }, store);
        return published;
      } finally {
        if (!published) await s.deleteAttachment(id).catch(() => undefined);
      }
    },

    async own(index: number, includeMedia: boolean, reveal: () => boolean): Promise<StoryMediaAnswer> {
      const answer = (state: string, count = 0, revision = 0) => ({ schemaVersion: 1, state, count, revision, mime: '', bytes: new Uint8Array() });
      const s = currentStore(), author = ownAci();
      const live = () => currentStore() === s && ownAci() === author && stories().enabled() && reveal();
      if (!s || !author || !live()) return answer('protected');
      const own = (stories().stored() ?? []).filter((row) => row.authorAci === author && row.expiresAt > now() && row.attachment)
        .sort((left, right) => right.timestamp - left.timestamp);
      const revision = stories().revision();
      if (!includeMedia) return answer('none', own.length, revision);
      if (reading || !Number.isSafeInteger(index) || index < 0 || index >= own.length) return answer('none', own.length, revision);
      const row = own[index]!, file = decodeFile(row.attachment);
      if (!file) return answer('none', own.length, revision);
      reading = true;
      try {
        if (!fitsCap(file.size) || !/^(image|video)\//i.test(file.contentType) || file.viewOnce) return answer('none', own.length, revision);
        const sealed = await s.getAttachment(storyMediaRef(author, row.timestamp));
        const canOpen = () => live() && row.expiresAt > now() &&
          (stories().stored() ?? []).some((item) => item.authorAci === author && item.timestamp === row.timestamp);
        if (!sealed || sealed.length !== sealedLength(file.size) || !canOpen()) return answer('none', own.length, revision);
        if (!(await sealedDigest(sealed)).equals(file.digest) || !canOpen()) return answer('none', own.length, revision);
        const plain = openChunked(file.key, file.nonce, sealed);
        try {
          return canOpen() ? { schemaVersion: 1, count: own.length, revision, state: 'ready', mime: file.contentType, bytes: Uint8Array.from(plain) }
            : answer('protected');
        } finally { plain.fill(0); }
      } finally {
        file.key.fill(0);
        reading = false;
      }
    },
  });
}
