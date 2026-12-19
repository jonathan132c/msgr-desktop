import { decodeFile, encodeFileValue, fitsCap, openChunked, sealedDigest, sealedLength } from './attachments-codec.js';
import type { Attachments } from './attachments.js';
import type { DeviceStore } from './device-store.js';
import { storyBackgrounds } from './messages-codec.js';
import { type Stories, type StoriesStore, type StoredStory, storyLifetimeMs, storyMediaRef } from './stories.js';
import { storyBackgroundNames } from './stories-security.js';

type MediaUpload = NonNullable<Awaited<ReturnType<Attachments['storyUpload']>>>;
type StoryMediaAnswer = { schemaVersion: number; state: string; count: number; revision: number; mime: string; bytes: Uint8Array;
  kind: string; text: string; background: string; font: string };

/**
 * MSGR-23.19-DESKTOP: the ONE order of this account's own stories, as a recipient's stories store sees them: the order the documents
 * were sent, oldest first (timestamp ascending). stories.ownMedia's index counts in it, so the row previews index count - 1 (the newest)
 * and the viewer opens on index 0 (the first posted) and walks forward.
 */
export const ownStoryOrder = (left: { timestamp: number }, right: { timestamp: number }) => left.timestamp - right.timestamp;

export function storyMedia(
  currentStore: () => DeviceStore | null,
  ownAci: () => string | null,
  stories: () => Stories,
  now: () => number,
) {
  let reading = false;
  return Object.freeze({
    async save(store: StoriesStore, author: string, timestamp: number, upload: MediaUpload, caption: string | null = null): Promise<boolean> {
      const s = currentStore();
      if (!s || s !== store || ownAci() !== author || !stories().enabled()) return false;
      const id = storyMediaRef(author, timestamp);
      await s.putAttachment(id, upload.sealed);
      let published = false;
      try {
        published = await stories().saveOwn({ authorAci: author, timestamp, groupId: null, text: null,
          attachment: encodeFileValue(upload.file), caption, link: null,
          receivedAt: timestamp, expiresAt: timestamp + storyLifetimeMs, viewed: true }, store);
        return published;
      } finally {
        if (!published) await s.deleteAttachment(id).catch(() => undefined);
      }
    },

    /**
     * MSGR-23.19-DESKTOP: a posted TEXT story to My story or a custom list (never a group) is kept as an own story too, so the row's
     * ring and preview see it. Same protections as save(): the open store, this account, Stories on. The text, its wire background
     * hex and font are stored exactly as a recipient stores them; no attachment, so nothing is sealed.
     */
    async saveText(store: StoriesStore, author: string, timestamp: number, text: StoredStory['text'], link: string | null): Promise<boolean> {
      const s = currentStore();
      if (!s || s !== store || ownAci() !== author || !stories().enabled() || !text) return false;
      return stories().saveOwn({ authorAci: author, timestamp, groupId: null, text: { ...text }, attachment: null, caption: null, link,
        receivedAt: timestamp, expiresAt: timestamp + storyLifetimeMs, viewed: true }, store);
    },

    async own(index: number, includeMedia: boolean, reveal: () => boolean): Promise<StoryMediaAnswer> {
      const answer = (state: string, count = 0, revision = 0): StoryMediaAnswer =>
        ({ schemaVersion: 1, state, count, revision, mime: '', bytes: new Uint8Array(), kind: '', text: '', background: '', font: '' });
      const s = currentStore(), author = ownAci();
      const live = () => currentStore() === s && ownAci() === author && stories().enabled() && reveal();
      if (!s || !author || !live()) return answer('protected');
      const own = (stories().stored() ?? []).filter((row) => row.authorAci === author && row.expiresAt > now() && (row.attachment || row.text))
        .sort(ownStoryOrder);
      const revision = stories().revision();
      if (!includeMedia) return answer('none', own.length, revision);
      // `none` is definitive (the renderer caches it until the revision moves); a busy or protection-dependent answer is `protected`.
      if (!Number.isSafeInteger(index) || index < 0 || index >= own.length) return answer('none', own.length, revision);
      if (reading) return answer('protected');
      const row = own[index]!;
      if (row.text && !row.attachment) {
        const background = storyBackgroundNames[(storyBackgrounds as readonly string[]).indexOf(row.text.background)];
        if (!background) return answer('none', own.length, revision);
        return live() ? { ...answer('ready', own.length, revision), kind: 'text', text: row.text.body, background, font: row.text.font } : answer('protected');
      }
      const file = decodeFile(row.attachment);
      if (!file) return answer('none', own.length, revision);
      reading = true;
      try {
        if (!fitsCap(file.size) || !/^(image|video)\//i.test(file.contentType) || file.viewOnce) return answer('none', own.length, revision);
        const sealed = await s.getAttachment(storyMediaRef(author, row.timestamp));
        const canOpen = () => live() && row.expiresAt > now() &&
          (stories().stored() ?? []).some((item) => item.authorAci === author && item.timestamp === row.timestamp);
        if (!sealed || sealed.length !== sealedLength(file.size)) return answer('none', own.length, revision);
        if (!canOpen()) return answer('protected');
        if (!(await sealedDigest(sealed)).equals(file.digest)) return answer('none', own.length, revision);
        if (!canOpen()) return answer('protected');
        const plain = openChunked(file.key, file.nonce, sealed);
        try {
          return canOpen() ? { ...answer('ready', own.length, revision), kind: 'media', mime: file.contentType, bytes: Uint8Array.from(plain) }
            : answer('protected');
        } finally { plain.fill(0); }
      } finally {
        file.key.fill(0);
        reading = false;
      }
    },
  });
}
