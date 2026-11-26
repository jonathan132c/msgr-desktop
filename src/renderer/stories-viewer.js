'use strict';
// Story viewer (MSGR-23.13-DESKTOP): the main area of design/msgr/DesktopStories.dc.html (stories-viewer.css). A classic deferred
// script wrapped so it adds no global; text is written with textContent only, every action fires only on a trusted event
// (event.isTrusted), and its only authority is the frozen window.msgr.invoke bridge over stories.open / story / view / media /
// openLink / chat (no aci, timestamp, pointer, key or URL ever crosses: a story is an index in the order stories.open froze).
//   - Opening: stories.js asks for the selected list row through #stories-main[data-request]; the viewer opens it there (the
//     row's first unviewed story, else its first) and writes the row it shows to #stories-main[data-ref], which stories.js
//     mirrors to the list selection. After the last story of the last row the viewer hides, data-ref is '' and
//     #stories-main[data-ended] keeps the list with nothing selected.
//   - The stage: one aria-hidden 3 px bar per story of the row (watched, the current .ds-run filling over 5 s, upcoming), the
//     header (initials, name, "<age> · <i> of <n>", Pause / Mute / More options with its "Go to chat"), a text story's body in
//     its background and font (data-background / data-font select stories-viewer.css's named values), a photo painted as RGBA
//     with putImageData (no image URL), a video's FRAMES painted the same way (the main process fetched, verified and decrypted
//     it, the isolated worker stripped its metadata and the isolated story player decodes it: no video byte reaches this
//     renderer; while a video shows, stories.media is asked again every frameMs with the viewer's paused / muted, renewing the
//     player and answering its newest frame), the caption and the link chip (stories.openLink: the main process opens the
//     STORED link). Any media failure (or a video the player cannot decode) shows "Couldn't load this story". The stage's
//     accessible name is the story's text, or "Photo" / "Video" plus its caption; a story that is no longer there clears the
//     header and shows one fresh bar for its 5 s.
//   - Showing a story asks stories.view (marked viewed on this computer only; nothing is sent to the author).
//   - Timing: a text or photo story (and a failure) advances after 5 s, a video after its duration (its bar's --sv-fill set to
//     it), on ONE controlled setTimeout; Space / Pause stops it (the bar's animation and the video paused) until Space again,
//     keeping the time left; while (prefers-reduced-motion: reduce) matches or the page is hidden nothing advances (a hidden page
//     also clears the picture and drops the video; visible again asks afresh).
//   - Keys (the document's while Stories shows): ArrowLeft / ArrowRight and the 48 px buttons move between stories and on to
//     the previous / next row in the frozen order; a click in the stage's left third goes back, its right two thirds forward;
//     Space pauses; M / Mute toggles a video's audio (kept for the viewer's later videos; a text or photo story changes
//     nothing); Escape and the 44 px Close stories return to Chats (the rail's own Chats entry). Pause and Mute keep their
//     names (aria-pressed says the state); their glyph (stories-viewer.css) and tooltip follow it.
// Nothing is stored in the renderer; nothing logs.
(() => {
  const by = (id) => document.getElementById(id);
  const main = by('stories-main'), viewer = by('sv-viewer'), stage = by('sv-stage'), bars = by('sv-bars'), bridge = window.msgr;
  if (!main || !viewer || !stage || !bars || !bridge) return;
  const ui = { avatar: by('sv-avatar'), name: by('sv-name'), meta: by('sv-meta'), text: by('sv-text'), picture: by('sv-picture'), error: by('sv-error'),
    caption: by('sv-caption'), link: by('sv-link'), pause: by('sv-pause'), mute: by('sv-mute'), more: by('sv-more'), menu: by('sv-menu'),
    goChat: by('sv-go-chat'), prev: by('sv-prev'), next: by('sv-next'), close: by('sv-close') };
  // A video: at most media-decoder.ts videoMaxMs long; its frames asked at most story-player.ts playerFrameRate (24) a second.
  const fillMs = 5000, fonts = ['display', 'body', 'mono'], maxEdge = 1600, maxVideoMs = 600_000, frameMs = 42;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const write = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  const str = (v) => (typeof v === 'string' ? v : '');
  const initials = (title) => {
    const words = title.split(/\s+/).filter((w) => w !== ''), first = (w) => (w === undefined ? '' : Array.from(w)[0].toUpperCase());
    return words.length > 1 ? first(words[0]) + first(words[words.length - 1]) : first(words[0]);
  };

  let active = false, count = 0, index = -1, paused = false, token = 0, timer = null, deadline = 0, remaining = fillMs;
  let storyMs = fillMs, muted = false, playing = false, frameTimer = null;
  const now = () => Date.now();
  const stop = () => { if (timer !== null) { clearTimeout(timer); timer = null; } };
  /** ONE advance timer for what is shown (5 s, or a video's duration); none while paused, reduced motion, a hidden page or nothing shown. */
  const arm = (ms = storyMs) => {
    stop(); remaining = ms;
    if (!active || paused || reduced.matches || document.hidden) return;
    deadline = now() + ms;
    timer = setTimeout(() => { timer = null; void step(1); }, ms);
  };
  const hold = () => { if (timer !== null) { remaining = Math.max(0, deadline - now()); stop(); } };

  const clearPicture = () => {
    const ctx = typeof ui.picture.getContext === 'function' ? ui.picture.getContext('2d') : null;
    if (ctx) ctx.clearRect(0, 0, ui.picture.width, ui.picture.height);
    ui.picture.width = 0; ui.picture.height = 0; ui.picture.hidden = true;
  };
  const paint = (m) => {
    const w = m.width, h = m.height, ctx = typeof ui.picture.getContext === 'function' ? ui.picture.getContext('2d') : null;
    if (!ctx || typeof ImageData !== 'function' || !Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1 || w > maxEdge || h > maxEdge
      || typeof m.rgba !== 'string' || m.rgba.length !== Math.ceil((w * h * 4) / 3) * 4) return false;
    const raw = atob(m.rgba), bytes = new Uint8ClampedArray(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    ui.picture.width = w; ui.picture.height = h;
    ctx.putImageData(new ImageData(bytes, w, h), 0, 0);
    bytes.fill(0);
    ui.picture.hidden = false;
    return true;
  };
  /** Drops the shown video: no more frames are asked (the player, no longer asked, stops itself) and its picture cleared. */
  const clearVideo = () => {
    if (frameTimer !== null) { clearTimeout(frameTimer); frameTimer = null; }
    if (playing) { playing = false; clearPicture(); }
  };
  /** Asks the playing video's next frame after frameMs (with the viewer's paused / muted); a failure ends it like any other. */
  const nextFrame = (t, i) => {
    frameTimer = setTimeout(async () => {
      frameTimer = null;
      if (t !== token || !playing) return;
      const m = await bridge.invoke('stories.media', { index: i, paused, muted }).catch(() => null);
      if (t !== token || !playing) return;
      if (!m || m.state !== 'ready' || (m.width !== 0 && !paint(m))) { failed(); arm(); return; }
      nextFrame(t, i);
    }, frameMs);
  };
  /** Starts a ready video answer (its duration, maybe a first frame); false when the answer does not fit. */
  const play = (m, t, i) => {
    if (!Number.isInteger(m.durationMs) || m.durationMs < 1 || m.durationMs > maxVideoMs || (m.width !== 0 && !paint(m))) return false;
    playing = true;
    nextFrame(t, i);
    return true;
  };
  /** A toggle's state: aria-pressed (its name stays), and the tooltip saying what activating it does. */
  const pressed = (node, on, title) => { node.setAttribute('aria-pressed', String(on)); node.setAttribute('title', title); };
  const renderBars = (position, total) => {
    bars.textContent = '';
    let current = null;
    for (let i = 1; i <= total; i++) {
      const bar = document.createElement('span');
      bar.className = i < position ? 'sv-bar sv-bar-watched' : 'sv-bar';
      if (i === position) { current = document.createElement('span'); current.className = 'ds-run'; bar.appendChild(current); }
      bars.appendChild(bar);
    }
    return current;
  };
  const failed = () => { clearPicture(); clearVideo(); storyMs = fillMs; ui.text.hidden = true; ui.error.hidden = false; };
  const closeMenu = () => { ui.menu.hidden = true; ui.more.setAttribute('aria-expanded', 'false'); };

  /** Ends the viewer: hidden, nothing shown; `ended` = it ran past the last row (the list then keeps nothing selected). */
  const finish = (ended) => {
    token++; stop(); active = false; index = -1; count = 0; paused = false;
    clearPicture(); clearVideo(); closeMenu(); viewer.hidden = true;
    stage.dataset.paused = 'false'; pressed(ui.pause, false, 'Pause (Space)');
    if (ended) main.dataset.ended = 'true'; else delete main.dataset.ended;
    main.dataset.ref = '';
  };
  const show = async (i) => {
    const t = ++token;
    stop(); closeMenu(); index = i;
    const s = await bridge.invoke('stories.story', { index: i }).catch(() => null);
    if (t !== token) return;
    stage.dataset.kind = ''; delete stage.dataset.background; delete stage.dataset.font; storyMs = fillMs;
    ui.caption.hidden = true; ui.link.hidden = true; ui.error.hidden = true; ui.text.hidden = true; clearPicture(); clearVideo();
    if (!s || s.found !== true) {
      // Nothing of the previous story stays: its header goes and one fresh bar runs for the failure's 5 s.
      write(ui.avatar, ''); write(ui.name, ''); write(ui.meta, ''); renderBars(1, 1);
      stage.setAttribute('aria-label', 'Story'); failed(); arm(); return;
    }
    const name = str(s.name) || 'Unknown', kind = ['text', 'photo', 'video'].includes(s.kind) ? s.kind : 'photo';
    const caption = str(s.caption), body = str(s.body), host = str(s.linkHost);
    if (typeof s.ref === 'string') main.dataset.ref = s.ref;
    write(ui.avatar, initials(name)); write(ui.name, name); write(ui.meta, str(s.meta));
    const total = Number.isInteger(s.total) && s.total > 0 && s.total <= 500 ? s.total : 1;
    const run = renderBars(Number.isInteger(s.position) && s.position >= 1 && s.position <= total ? s.position : 1, total);
    stage.dataset.kind = kind;
    if (kind === 'text') {
      if (/^#[0-9A-F]{6}$/.test(str(s.background))) stage.dataset.background = s.background.slice(1);
      if (fonts.includes(s.font)) stage.dataset.font = s.font;
      write(ui.text, body); ui.text.hidden = false;
    }
    write(ui.caption, caption); ui.caption.hidden = caption === '';
    write(ui.link, host); ui.link.setAttribute('aria-label', `Open link ${host}`); ui.link.hidden = host === '';
    stage.setAttribute('aria-label', kind === 'text' ? body : `${kind === 'photo' ? 'Photo' : 'Video'}${caption ? `, ${caption}` : ''}`);
    void bridge.invoke('stories.view', { index: i }).catch(() => null);
    if (kind !== 'text') {
      const m = document.hidden ? null : await bridge.invoke('stories.media', { index: i, paused, muted }).catch(() => null);
      if (t !== token) return;
      if (!m || m.state !== 'ready' || !(kind === 'video' ? play(m, t, i) : paint(m))) failed();
      else if (kind === 'video') { storyMs = m.durationMs; if (run) run.style.setProperty('--sv-fill', `${storyMs}ms`); }
    }
    arm();
  };
  /** Moves `dir` stories in the frozen order; before the first restarts it, past the last ends the viewer. */
  const step = async (dir) => {
    if (!active) return;
    const next = index + dir;
    if (next >= count) { finish(true); return; }
    await show(Math.max(0, next));
  };
  const open = async (ref) => {
    const t = ++token;
    stop();
    const o = await bridge.invoke('stories.open', { ref }).catch(() => null);
    if (t !== token) return;
    if (!o || o.opened !== true || !Number.isInteger(o.count) || o.count < 1 || !Number.isInteger(o.index)) { finish(false); return; }
    active = true; count = o.count; paused = false;
    stage.dataset.paused = 'false'; pressed(ui.pause, false, 'Pause (Space)');
    delete main.dataset.ended; viewer.hidden = false;
    await show(Math.min(Math.max(0, o.index), count - 1));
  };
  const togglePause = () => {
    if (!active) return;
    paused = !paused;
    stage.dataset.paused = String(paused); pressed(ui.pause, paused, paused ? 'Play (Space)' : 'Pause (Space)');
    if (paused) hold(); else arm(remaining);
    // A playing video's player takes `paused` with the next frame ask.
  };
  // Mute only affects a video: for a text or photo story (or before a video plays) it changes nothing. The player takes it
  // with the next frame ask.
  const toggleMute = () => {
    if (!active || stage.dataset.kind !== 'video' || !playing) return;
    muted = !muted;
    pressed(ui.mute, muted, muted ? 'Unmute (M)' : 'Mute (M)');
  };
  const toChats = () => { finish(false); const chats = by('rail-chats'); if (chats) chats.click(); };

  // A row to open: stories.js writes #stories-main[data-request] (opening Stories, a trusted row click).
  new MutationObserver(() => {
    const ref = main.dataset.request;
    if (ref === undefined) return;
    delete main.dataset.request;
    if (document.body.dataset.view === 'stories' && /^[0-9a-f]{32}$/.test(ref)) void open(ref);
  }).observe(main, { attributes: true, attributeFilter: ['data-request'] });
  // Leaving Stories ends the viewer (the next opening starts afresh).
  new MutationObserver(() => { if (document.body.dataset.view !== 'stories' && (active || main.dataset.ended)) finish(false); })
    .observe(document.body, { attributes: true, attributeFilter: ['data-view'] });

  const trusted = (fn) => (event) => { if (event.isTrusted) fn(event); };
  ui.prev.addEventListener('click', trusted(() => { void step(-1); }));
  ui.next.addEventListener('click', trusted(() => { void step(1); }));
  ui.pause.addEventListener('click', trusted(togglePause));
  ui.mute.addEventListener('click', trusted(toggleMute));
  ui.close.addEventListener('click', trusted(toChats));
  ui.more.addEventListener('click', trusted(() => {
    const opening = ui.menu.hidden;
    ui.menu.hidden = !opening; ui.more.setAttribute('aria-expanded', String(opening));
    if (opening) ui.goChat.focus();
  }));
  ui.goChat.addEventListener('click', trusted(() => {
    const at = index;
    closeMenu();
    void bridge.invoke('stories.chat', { index: at }).catch(() => null).then((c) => {
      if (!c || c.found !== true || typeof c.chatRef !== 'string' || c.chatRef === '') return;
      toChats();
      const rows = by('chat-rows'), row = rows ? Array.from(rows.children).find((n) => n.dataset.ref === c.chatRef) : undefined;
      if (row) row.click();
    });
  }));
  ui.link.addEventListener('click', trusted(() => { void bridge.invoke('stories.openLink', { index }).catch(() => null); }));
  // The stage: a click outside its controls goes back in the left third, forward in the right two thirds.
  const inControl = (node) => { for (let at = node; at && at !== stage; at = at.parentNode) if (at.tagName === 'BUTTON' || at === ui.menu) return true; return false; };
  stage.addEventListener('click', trusted((event) => {
    if (!active || inControl(event.target)) return;
    if (!ui.menu.hidden) { closeMenu(); return; }
    const box = stage.getBoundingClientRect();
    void step(event.clientX - box.left < box.width / 3 ? -1 : 1);
  }));
  document.body.addEventListener('keydown', (event) => {
    if (!event.isTrusted || !active || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || document.body.dataset.view !== 'stories') return;
    const key = event.key;
    if (key === 'ArrowRight') void step(1);
    else if (key === 'ArrowLeft') void step(-1);
    else if (key === ' ' || key === 'Spacebar') togglePause();
    else if (key === 'm' || key === 'M') toggleMute();
    else if (key === 'Escape') { if (!ui.menu.hidden) { closeMenu(); ui.more.focus(); } else toChats(); }
    else return;
    event.preventDefault();
  });
  if (typeof reduced.addEventListener === 'function') reduced.addEventListener('change', () => { if (reduced.matches) hold(); else arm(remaining); });
  document.addEventListener('visibilitychange', () => {
    if (!active) return;
    if (document.hidden) { hold(); clearPicture(); clearVideo(); } else void show(index);
  });
})();
