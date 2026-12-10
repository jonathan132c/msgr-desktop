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
  const bridge = window.msgr;
  if (!pick || !input || !mine || !compose || !viewer || !thumbnail || !info || !bridge) return;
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
  const visible = () => !document.hidden && document.body.dataset.view === 'stories';
  const clearThumbnail = () => { thumbnailRevision = null; clear(thumbnail); };
  const refreshCount = async () => {
    if (!visible()) { clearThumbnail(); return; }
    const result = await bridge.invoke('stories.ownMedia', { index: 0, includeMedia: false }).catch(() => null);
    if (!visible()) return;
    count = result?.count ?? 0;
    info.textContent = count ? (count === 1 ? '1 update' : `${count} updates`) : emptyInfo;
    if (!count) {
      clearThumbnail();
      if (viewer.open) viewer.close();
    } else if (!viewer.open && result.revision !== thumbnailRevision) {
      const latest = await bridge.invoke('stories.ownMedia', { index: 0, includeMedia: true }).catch(() => null);
      if (visible() && !viewer.open && latest?.state === 'ready') {
        render(thumbnail, latest.bytes, latest.mime, false);
        thumbnailRevision = latest.revision;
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
    render(stage, result.bytes, result.mime, true);
    result.bytes.fill(0);
    count = result.count;
    index = at;
    previous.disabled = index === 0;
    next.disabled = index + 1 >= count;
  };
  mine.addEventListener('click', (event) => {
    if (!event.isTrusted || !count) return;
    event.stopImmediatePropagation();
    viewer.showModal();
    void showOwn(0);
  }, true);
  previous.addEventListener('click', () => { if (index > 0) void showOwn(index - 1); });
  next.addEventListener('click', () => { if (index + 1 < count) void showOwn(index + 1); });
  by('story-own-close').addEventListener('click', () => viewer.close());
  viewer.addEventListener('close', () => { version++; clear(stage); });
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
