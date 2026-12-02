'use strict';
(() => {
  const by = (name) => document.getElementById(`story-viewer-${name}`);
  const root = document.getElementById('story-viewer'), bridge = window.msgr;
  if (!root || !bridge) return;
  const stage = by('stage'), player = by('player'), progress = by('progress'), canvas = by('canvas');
  const pause = by('pause'), mute = by('mute'), menu = by('menu'), more = by('more'), link = by('link');
  const storyLists = [document.getElementById('stories-new'), document.getElementById('stories-viewed')];
  const storiesEntry = document.getElementById('rail-stories');
  const chatRows = document.getElementById('chat-rows');
  let pendingChat = null;
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const storyVisible = () => document.body.dataset.view === 'stories' && !document.hidden;
  const invoke = (channel, payload) => bridge.invoke(channel, payload).catch(() => null);
  const emitSelection = (ref) => root.dispatchEvent(new CustomEvent('msgr:story-current', { detail: ref }));
  const closeMain = () => { void invoke('stories.open', { ref: '', index: -1 }); };
  let order = [], ref = '', index = 0, count = 0, generation = 0, current = null;
  const markedRows = new Set(), movedRows = new Set();
  let sections = new Map();
  let deadline = null, poll = null, duration = 0, spent = 0, since = 0, paused = false, muted = true;
  let holdRevision = 0;
  let asking = false, controlsChanged = false, videoEnded = false, segment = null, marked = false, markRetry = null;

  const cancelDeadline = () => { clearTimeout(deadline); deadline = null; };
  const cancelPoll = () => { clearTimeout(poll); poll = null; };
  function clearPixels() {
    canvas.hidden = true;
    canvas.width = canvas.height = 0;
  }
  function closeMenu(focus) {
    if (menu.hidden) return;
    menu.hidden = true;
    more.setAttribute('aria-expanded', 'false');
    if (focus) more.focus();
    syncPlayback();
  }
  function resetStory() {
    generation++; cancelDeadline(); cancelPoll();
    clearTimeout(markRetry); markRetry = null;
    current = null; duration = spent = since = 0;
    asking = controlsChanged = videoEnded = marked = false;
    paused = false; segment = null;
    closeMenu(false); clearPixels();
    player.hidden = by('hints').hidden = true;
    progress.textContent = '';
    for (const id of ['name', 'subtitle', 'text', 'caption', 'avatar']) by(id).textContent = '';
    stage.setAttribute('aria-label', 'Story');
    stage.style.backgroundColor = '';
    stage.dataset.font = '';
    for (const id of ['text', 'caption', 'loading', 'error', 'link', 'chat-note']) by(id).hidden = true;
  }
  function clear() {
    resetStory();
    ref = ''; index = count = 0;
    emitSelection(''); closeMain();
  }
  function closeToChats() {
    clear();
    const chats = document.getElementById('rail-chats');
    chats?.click(); chats?.focus();
  }
  function showBars() {
    progress.textContent = ''; segment = null;
    for (let i = 0; i < count; i++) {
      const bar = document.createElement('span');
      if (i === index) segment = bar;
      progress.appendChild(bar);
    }
    paintWatched();
    if (progress.scrollWidth > progress.clientWidth) {
      segment.scrollIntoView({ block: 'nearest', inline: 'center', container: 'nearest' });
    }
  }
  function paintWatched() {
    for (let i = 0; i < count; i++) {
      progress.children[i].className = i !== index && current.viewed[i] === '1' ? 'ds-watched' : '';
    }
  }
  function armDeadline() {
    cancelDeadline();
    if (!duration || paused || !menu.hidden || motion.matches || !storyVisible()) return;
    const mine = generation;
    deadline = setTimeout(() => {
      if (mine === generation && !paused && menu.hidden && !motion.matches && storyVisible()) step(1);
    }, videoEnded ? 0 : Math.max(0, duration - spent));
  }
  const elapsed = () => Math.min(duration, spent + (stage.dataset.paused === 'true' ? 0 : performance.now() - since));
  function start(ms, position = 0) {
    duration = ms; spent = position; since = performance.now();
    if (segment) segment.textContent = '';
    const fill = document.createElement('span');
    fill.className = 'ds-run';
    stage.style.setProperty('--ds-duration', `${ms}ms`);
    stage.style.setProperty('--ds-offset', `-${position}ms`);
    segment?.appendChild(fill);
    syncPlayback();
    armDeadline();
  }
  function syncPlayback() {
    const held = paused || !menu.hidden;
    const wasHeld = stage.dataset.paused === 'true';
    if (held !== wasHeld) holdRevision++;
    if (duration && held !== wasHeld) {
      const at = performance.now();
      if (held) { spent = Math.min(duration, spent + at - since); cancelDeadline(); }
      else { since = at; armDeadline(); }
    }
    stage.dataset.paused = String(held);
    pause.dataset.paused = String(paused);
    const action = paused ? 'Resume' : 'Pause';
    pause.setAttribute('aria-label', action);
    pause.setAttribute('title', `${action} (Space)`);
    mute.dataset.muted = String(muted);
    mute.setAttribute('aria-pressed', String(current?.kind === 'video' && muted));
    mute.setAttribute('aria-disabled', String(current?.kind !== 'video'));
  }
  function controls() {
    syncPlayback();
    if (current?.kind === 'video' && !videoEnded) {
      controlsChanged = true;
      if (!asking) void fetchMedia(generation);
    }
  }
  async function mark() {
    if (marked || current.viewed[index] === '1') return;
    marked = true;
    const mine = generation;
    markedRows.add(ref);
    const result = await invoke('stories.view', { ref, index });
    if (result?.done || mine !== generation || !storyVisible()) return;
    markRetry = setTimeout(() => {
      if (mine !== generation || !storyVisible()) return;
      markRetry = null;
      marked = false;
      void mark();
    }, 500);
  }
  function mediaFailure() {
    clearPixels();
    by('loading').hidden = true;
    current = { ...current, kind: 'failed' };
    syncPlayback();
    by('error').hidden = false;
    if (duration) {
      cancelDeadline(); spent = duration = 0;
      showBars();
    }
    start(5000);
  }
  function draw(frame) {
    const bytes = Uint8Array.fromBase64(frame.rgba);
    const rgba = new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    try {
      if (canvas.width !== frame.width || canvas.height !== frame.height) { canvas.width = frame.width; canvas.height = frame.height; }
      const ctx = canvas.getContext('2d');
      if (!ctx) return false;
      ctx.putImageData(new ImageData(rgba, frame.width, frame.height), 0, 0);
      canvas.hidden = false;
      return true;
    } finally { rgba.fill(0); }
  }
  function scheduleMedia(mine, fn, delay) {
    cancelPoll();
    poll = setTimeout(() => { if (generation === mine && storyVisible()) void fn(mine); }, delay);
  }
  async function fetchMedia(mine) {
    if (asking || generation !== mine || !storyVisible()) return;
    cancelPoll();
    asking = true; controlsChanged = false;
    const requestedHoldRevision = holdRevision;
    const state = await invoke('stories.media', { ref, index, muted, paused: paused || !menu.hidden });
    if (generation !== mine || !storyVisible()) return;
    asking = false;
    // A reply can upload pixels after Space or the menu changes the clock. Keep the established
    // fill frozen until a fresh playing reply can synchronize it again.
    const canSyncProgress = !duration || (requestedHoldRevision === holdRevision && !paused && menu.hidden);
    if (state?.state === 'protected') { clear(); return; }
    if (state?.state === 'paused') {
      if (controlsChanged) void fetchMedia(mine);
      else scheduleMedia(mine, fetchMedia, 250);
      return;
    }
    if (state?.state === 'busy') { scheduleMedia(mine, fetchMedia, 100); return; }
    const heldFrame = state?.state === 'held-frame';
    if (!heldFrame) {
      if (state?.state !== 'video' && state?.state !== 'photo') { mediaFailure(); return; }
      try { if (!draw(state)) { mediaFailure(); return; } } catch { mediaFailure(); return; }
      by('loading').hidden = true;
      void mark();
      if (state.state === 'photo') { start(5000); return; }
    }
    videoEnded = state.position === state.duration;
    if (canSyncProgress && (!heldFrame || duration !== state.duration || Math.floor(elapsed()) !== state.position)) {
      start(state.duration, state.position);
    }
    if (videoEnded) { armDeadline(); return; }
    if (controlsChanged) void fetchMedia(mine);
    else scheduleMedia(mine, fetchMedia, heldFrame || paused || !menu.hidden ? 250 : 100);
  }
  function showAuthor(name) {
    const words = name.trim().split(/\s+/);
    const initials = (Array.from(words[0] || '')[0] ?? '') + (words.length > 1 ? Array.from(words.at(-1))[0] : '');
    by('avatar').textContent = initials.toUpperCase();
    by('name').textContent = name;
  }
  const showPosition = (age) => { by('subtitle').textContent = `${age} · ${index + 1} of ${count}`; };
  async function show(at, restore = null) {
    resetStory();
    index = at;
    const mine = generation;
    const answer = await invoke('stories.story', { ref, index });
    if (generation !== mine || !storyVisible()) return;
    if (!answer || !answer.reveal) { clear(); return; }
    current = answer; count = answer.count;
    showAuthor(answer.name);
    showPosition(answer.age);
    by('caption').textContent = answer.caption; by('caption').hidden = !answer.caption;
    link.hidden = !answer.hasLink;
    stage.dataset.font = answer.font;
    stage.style.backgroundColor = answer.background;
    const text = by('text'), isText = answer.kind === 'text';
    text.hidden = !isText; text.textContent = answer.text;
    const mediaName = answer.kind === 'video' ? 'Video' : 'Photo';
    stage.setAttribute('aria-label', isText ? answer.text : [mediaName, answer.caption].filter(Boolean).join(' '));
    player.hidden = by('hints').hidden = false;
    showBars(); syncPlayback();
    if (restore && (document.activeElement === document.body || document.activeElement === restore)) {
      (restore.hidden ? pause : restore).focus({ preventScroll: true });
    }
    if (isText) { void mark(); start(5000); }
    else { by('loading').hidden = false; void fetchMedia(mine); }
  }
  async function open(next, at, restore = null) {
    resetStory();
    ref = next;
    emitSelection(ref);
    const mine = generation;
    const answer = await invoke('stories.open', { ref, index: at });
    if (generation !== mine || !storyVisible()) return;
    if (!answer?.count) { clear(); return; }
    await show(answer.index, restore);
  }
  function step(offset) {
    if (!current) return;
    const next = index + offset;
    const focused = document.activeElement;
    const restore = player.contains(focused) ? focused : null;
    if (next >= 0 && next < count) { void show(next, restore); return; }
    const row = order[order.indexOf(ref) + offset];
    if (row) void open(row, offset < 0 ? -2 : 0, restore);
    else if (offset > 0) {
      clear();
      storiesEntry?.focus();
    }
  }
  root.addEventListener('msgr:story-rows', (event) => {
    const { rows, reset } = event.detail;
    const live = rows.map((row) => row.ref), liveRefs = new Set(live);
    if (reset) { markedRows.clear(); movedRows.clear(); }
    for (const row of markedRows) if (!liveRefs.has(row)) markedRows.delete(row);
    for (const row of movedRows) if (!liveRefs.has(row)) movedRows.delete(row);
    for (const row of rows) {
      if (row.section === 'new') movedRows.delete(row.ref);
      else if (markedRows.has(row.ref) && sections.get(row.ref) === 'new') movedRows.add(row.ref);
    }
    // Follow the displayed order, reinserting rows moved to Viewed by this viewer at their traversal position.
    const next = live.filter((row) => !movedRows.has(row));
    for (let i = order.length - 1; !reset && i >= 0; i--) {
      const row = order[i];
      if (!movedRows.has(row)) continue;
      const after = order.slice(i + 1).find((candidate) => next.includes(candidate));
      next.splice(after === undefined ? next.length : next.indexOf(after), 0, row);
    }
    order = reset ? live : next;
    sections = new Map(rows.map((row) => [row.ref, row.section]));
    if (ref && !liveRefs.has(ref)) { clear(); return; }
    if (!current) return;
    const mine = generation;
    void invoke('stories.story', { ref, index }).then((answer) => {
      if (mine !== generation || !storyVisible()) return;
      if (!answer?.reveal) { clear(); return; }
      current.viewed = answer.viewed;
      if (current.name !== answer.name) {
        current.name = answer.name;
        showAuthor(answer.name);
      }
      if (count !== answer.count) {
        count = answer.count; showBars();
        if (duration) start(duration, elapsed());
      } else paintWatched();
      showPosition(answer.age);
    });
  });
  root.addEventListener('msgr:story-open', (event) => { if (storyVisible()) void open(event.detail, -1); });
  const button = (id, action) => by(id).addEventListener('click', (event) => { if (event.isTrusted && storyVisible()) action(); });
  button('prev', () => step(-1)); button('next', () => step(1)); button('close', closeToChats);
  const togglePause = () => { if (current) { paused = !paused; controls(); } };
  const toggleMute = () => { if (current?.kind === 'video') { muted = !muted; controls(); } };
  button('pause', togglePause); button('mute', toggleMute);
  button('more', () => {
    if (!menu.hidden) { closeMenu(true); controls(); return; }
    by('chat-note').hidden = true;
    menu.hidden = false; more.setAttribute('aria-expanded', 'true');
    by('chat').focus(); controls();
  });
  button('link', () => { if (current?.hasLink) void invoke('stories.openLink', { ref, index }); });
  const activateChat = () => {
    if (!pendingChat || document.body.dataset.view !== 'workspace') return false;
    const row = Array.from(chatRows.children).find((node) => node.dataset.ref === pendingChat.ref);
    if (!row) return false;
    pendingChat = null;
    if (row.hidden) Array.from(document.getElementById('folder-tabs')?.children ?? []).find((tab) => tab.dataset.ref === 'all')?.click();
    row.focus(); row.click();
    return true;
  };
  chatRows?.addEventListener('msgr:chats', (event) => {
    if (pendingChat && !activateChat() && event.detail.asked >= pendingChat.asked) pendingChat = null;
  });
  chatRows?.addEventListener('click', () => { pendingChat = null; });
  button('chat', async () => {
    const mine = generation;
    const answer = await invoke('stories.chat', { ref, index });
    if (mine !== generation || !storyVisible()) return;
    // No listed chat for this author: say so (shown and announced by the role=status note) instead of closing silently.
    if (!answer?.ref || !chatRows) { closeMenu(true); by('chat-note').hidden = false; controls(); return; }
    closeToChats();
    pendingChat = { ref: answer.ref, asked: Number(chatRows.dataset.asked || 0) + 1 };
    if (!activateChat()) chatRows.dispatchEvent(new CustomEvent('msgr:chats-refresh'));
  });
  stage.addEventListener('click', (event) => {
    if (!event.isTrusted || !storyVisible() ||
        [pause, mute, more, menu, link].some((control) => control.contains(event.target))) return;
    const { left, width } = stage.getBoundingClientRect();
    if (width > 0) step(event.clientX - left < width / 3 ? -1 : 1);
  });
  document.body.addEventListener('keydown', (event) => {
    if (!event.isTrusted || event.repeat || event.defaultPrevented || !storyVisible() || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'Escape') {
      if (menu.hidden) closeToChats(); else { closeMenu(true); controls(); }
    } else if (!menu.hidden) return;
    else if (event.key === 'ArrowLeft') step(-1);
    else if (event.key === 'ArrowRight') step(1);
    else if (event.key.toLowerCase() === 'm') toggleMute();
    else if (event.key === ' ' && current &&
             (event.target?.tagName !== 'BUTTON' || event.target === storiesEntry ||
              (storyLists.includes(event.target.parentNode) && event.target.dataset.ref === ref))) togglePause();
    else return;
    event.preventDefault();
  });
  root.addEventListener('focusout', (event) => {
    if (!menu.hidden && event.relatedTarget && !menu.contains(event.relatedTarget) && event.relatedTarget !== more) {
      closeMenu(false); controls();
    }
  });
  motion.addEventListener('change', () => {
    if (motion.matches) cancelDeadline();
    else if (duration) start(duration, elapsed());
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden && ref) clear(); });
  window.addEventListener('msgr:story-pixels-revoked', () => {
    if (ref) clear();
  });
  new MutationObserver(() => {
    if (document.body.dataset.view !== 'workspace') pendingChat = null;
    if (document.body.dataset.view !== 'stories') { if (ref) clear(); order = []; }
  }).observe(document.body, { attributes: true, attributeFilter: ['data-view'] });
})();
