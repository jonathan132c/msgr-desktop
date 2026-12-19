'use strict';
// The My story row's preview and the own-story viewer (MSGR-23.19-DESKTOP). MSGR-23.21-DESKTOP removed this script's file picker, its
// FileReader staging and its stories.postMedia call: a photo or video is now picked, read, sanitized and posted by the main process
// through story-compose.js's Photo / Video tabs, so this script holds no file, path or bytes-to-send. Its early-return guard depends ONLY
// on the own-story nodes below (a missing picker node must never silently stop the preview and the viewer).
(() => {
  const by = (id) => document.getElementById(id);
  const mine = by('stories-mine');
  const viewer = by('story-own-viewer'), stage = by('story-own-stage'), previous = by('story-own-previous'), next = by('story-own-next');
  const thumbnail = by('story-own-thumbnail');
  const info = mine?.querySelector('.stories-mine-sub');
  const emptyInfo = info?.textContent;
  // MSGR-23.19-DESKTOP: window.msgr is read at each call (as story-compose.js does), never captured once at load.
  const bridge = { invoke: async (...args) => window.msgr.invoke(...args) };
  if (!mine || !viewer || !thumbnail || !info) return;
  let count = 0, index = 0, version = 0, thumbnailRevision = null;
  const urls = new Map();
  const clear = (container) => {
    if (urls.has(container)) URL.revokeObjectURL(urls.get(container));
    urls.delete(container);
    container.replaceChildren();
  };
  const render = (container, bytes, type, controls) => {
    clear(container);
    const video = type.startsWith('video/');
    const media = document.createElement(video ? 'video' : 'img');
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    urls.set(container, url);
    media.src = url;
    if (video) {
      media.controls = controls;
      media.playsInline = true;
      media.muted = !controls;
      if (!controls) media.preload = 'auto';
    }
    else media.alt = 'Story photo';
    container.appendChild(media);
  };
  // A text story is a tile (textContent only: the body is never markup); a media story goes through render().
  const show = (container, answer, controls) => {
    if (answer.kind !== 'text') { render(container, answer.bytes, answer.mime, controls); return; }
    clear(container);
    const tile = document.createElement('div');
    tile.className = 'story-own-tile';
    tile.dataset.background = answer.background;
    tile.dataset.font = answer.font;
    tile.textContent = answer.text;
    container.appendChild(tile);
  };
  const visible = () => !document.hidden && document.body.dataset.view === 'stories';
  const clearThumbnail = () => { thumbnailRevision = null; clear(thumbnail); };
  const refreshCount = async () => {
    if (!visible()) { clearThumbnail(); return; }
    const result = await bridge.invoke('stories.ownMedia', { index: 0, includeMedia: false }).catch(() => null);
    if (!visible()) return;
    count = result?.count ?? 0;
    // MSGR-23.19-DESKTOP: the row's state on EVERY answer, a failed call and a count back at 0 (expiry, deletion) included: fail toward none.
    mine.dataset.ownStory = count ? 'active' : 'none';
    info.textContent = count ? (count === 1 ? '1 update' : `${count} updates`) : emptyInfo;
    if (!count) {
      clearThumbnail();
      if (viewer.open) viewer.close();
    } else if (!viewer.open && result.revision !== thumbnailRevision) {
      // The preview is the most recent story: own stories count oldest first, so it is the last index.
      const latest = await bridge.invoke('stories.ownMedia', { index: count - 1, includeMedia: true }).catch(() => null);
      if (visible() && !viewer.open) {
        if (latest?.state === 'ready') {
          show(thumbnail, latest, false);
          thumbnailRevision = latest.revision;
        } else if (latest?.state === 'none') {
          // Only a definitive none (story-media.ts) is cached until the store revision moves; a busy main-process read or a
          // protection change mid-read answers protected, which, like a failed call, stays transient and is asked again next poll.
          clear(thumbnail);
          thumbnailRevision = latest.revision;
        } else clearThumbnail();
      }
      latest?.bytes?.fill(0);
    }
  };
  const showOwn = async (at) => {
    const revision = ++version;
    clear(stage);
    stage.textContent = 'Opening story…';
    const result = await bridge.invoke('stories.ownMedia', { index: at, includeMedia: true }).catch(() => null);
    if (document.hidden || revision !== version || !viewer.open) { result?.bytes?.fill(0); return; }
    if (result?.state !== 'ready') {
      stage.textContent = 'Story unavailable';
      return;
    }
    show(stage, result, true);
    result.bytes.fill(0);
    count = result.count;
    index = at;
    previous.disabled = index === 0;
    next.disabled = index + 1 >= count;
  };
  // MSGR-23.19-DESKTOP: with a story, a click on the profile image, or a keyboard / assistive-technology activation of the row (detail 0:
  // Enter / Space), opens the viewer on the first story in recipient order; a pointer click anywhere else on the row falls through to
  // story-compose.js's opener (New story), which the header's #stories-compose button also opens.
  mine.addEventListener('click', (event) => {
    if (!event.isTrusted || !count) return;
    if (event.detail !== 0 && !event.target.closest?.('.story-avatar')) return;
    event.stopImmediatePropagation();
    viewer.showModal();
    void showOwn(0);
  }, true);
  previous.addEventListener('click', () => { if (index > 0) void showOwn(index - 1); });
  next.addEventListener('click', () => { if (index + 1 < count) void showOwn(index + 1); });
  by('story-own-close').addEventListener('click', () => viewer.close());
  viewer.addEventListener('close', () => { version++; clear(stage); mine.focus(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { viewer.close(); clearThumbnail(); }
    else void refreshCount();
  });
  const poll = () => { void refreshCount().finally(() => setTimeout(poll, 1000)); };
  poll();
})();
