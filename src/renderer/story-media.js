'use strict';
(() => {
  const by = (id) => document.getElementById(id);
  const pick = by('stories-photos'), input = by('story-media-file'), mine = by('stories-mine');
  const compose = by('story-media-compose'), preview = by('story-media-preview'), progress = by('story-media-progress');
  const post = by('story-media-post'), cancel = by('story-media-cancel');
  const viewer = by('story-own-viewer'), stage = by('story-own-stage'), previous = by('story-own-previous'), next = by('story-own-next');
  const thumbnail = by('story-own-thumbnail');
  const info = mine?.querySelector('.stories-mine-sub');
  const emptyInfo = info?.textContent;
  // MSGR-23.19-DESKTOP: window.msgr is read at each call (as story-compose.js does), never captured once at load.
  const bridge = { invoke: async (...args) => window.msgr.invoke(...args) };
  if (!pick || !input || !mine || !compose || !viewer || !thumbnail || !info) return;
  const sizeCap = 100 * 1024 * 1024, chunk = 3 * 1024 * 1024;
  let selected = null, staged = '', posting = false, count = 0, index = 0, version = 0, thumbnailRevision = null;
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
  const closeCompose = () => {
    if (posting) return;
    compose.close();
  };
  const openPicker = (event) => { if (event.isTrusted && !posting) input.click(); };
  pick.addEventListener('click', openPicker);
  input.addEventListener('change', () => {
    selected = input.files?.[0] ?? null;
    input.value = '';
    if (!selected) return;
    staged = '';
    progress.textContent = '';
    if (!/^(image|video)\//.test(selected.type) || selected.size > sizeCap) {
      selected = null;
      progress.textContent = 'Choose a photo or video up to 100 MB';
    }
    post.disabled = !selected;
    if (selected) render(preview, selected, selected.type, true);
    compose.showModal();
  });
  const encode = (part) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = reject;
    reader.readAsDataURL(part);
  });
  const stageFile = async (file) => {
    const opened = await bridge.invoke('attachments.begin', { name: file.name, type: file.type, size: file.size });
    if (opened.state !== 'open') return '';
    for (let at = 0; at < file.size; at += chunk) {
      await bridge.invoke('attachments.append', { ref: opened.ref, bytes: await encode(file.slice(at, at + chunk)) });
    }
    return opened.ref;
  };
  post.addEventListener('click', async (event) => {
    if (!event.isTrusted || posting || !selected) return;
    posting = true;
    post.disabled = true;
    cancel.disabled = true;
    progress.textContent = 'Preparing media…';
    try {
      staged ||= await stageFile(selected);
      if (!staged) throw new Error('media unavailable');
      progress.textContent = 'Posting to My story…';
      const result = await bridge.invoke('stories.postMedia', { ref: staged, audience: 'my-story' });
      if (result.state !== 'posted') throw new Error('post unsuccessful');
      compose.close();
      void refreshCount();
    } catch {
      progress.textContent = 'Couldn’t post the story. Try again.';
    } finally {
      posting = false;
      post.disabled = !selected;
      cancel.disabled = false;
    }
  });
  cancel.addEventListener('click', closeCompose);
  compose.addEventListener('cancel', (event) => { if (posting) event.preventDefault(); });
  compose.addEventListener('close', () => { selected = null; staged = ''; clear(preview); });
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
    if (document.hidden) { viewer.close(); clearThumbnail(); clear(preview); }
    else {
      if (compose.open && selected) render(preview, selected, selected.type, true);
      void refreshCount();
    }
  });
  const poll = () => { void refreshCount().finally(() => setTimeout(poll, 1000)); };
  poll();
})();
