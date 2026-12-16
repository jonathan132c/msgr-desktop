'use strict';
// Story viewer (MSGR-23.13-DESKTOP): the Stories view's main area (design/msgr/DesktopStories.dc.html; story-viewer.css). A classic
// deferred script wrapped so it adds no global; text is written with textContent only and every pointer and key action fires
// only on a trusted event. Its only authority is the frozen window.msgr.invoke bridge over stories.open / view / markViewed / media / openLink
// (opaque row and story refs; every word it shows is the main process's: name, subtitle, body, caption).
//   - Selection handshake with stories.js, which stays the ONE owner of the list's selection: stories.js writes the selected row's
//     ref to #stories[data-selected] ('' for none); this script asks for a change by writing #stories[data-select-request]
//     "<n>:<ref>" ("<n>:" = nothing selected), which stories.js applies. A row is played oldest first from its first unviewed story.
//   - Playback: one setTimeout at a time, re-armed per story: a text or photo story for 5 s, a video for the duration main answers
//     (the current bar's .ds-run fills over that time). Space / Pause holds it until Space again; a hidden page holds it too;
//     (prefers-reduced-motion: reduce) arms nothing (story-viewer.css stops .ds-run at half). A story is marked viewed (locally,
//     stories.markViewed) when it is shown. A photo's pixels come from stories.media (painted with putImageData, no URL); any
//     failure shows "Couldn't load this story" and moves on after 5 s. A video shows no picture (named gap: no isolated video decoder).
//   - Navigation: ArrowLeft / ArrowRight and the Previous / Next buttons move between stories and on to the previous / next row
//     in the list order captured when viewing began (the selection follows); a trusted click on the stage's left third goes back,
//     its right two thirds forward. After the last row the viewer empties and nothing is selected. Esc and Close stories return to
//     Chats (the rail's Chats entry); More options holds "Go to chat", which opens that person's (or group's) conversation.
//   - M (and Mute) toggles a video story's sound state only (#story-viewer[data-muted]); for text and photo it changes nothing.
//   - Accessibility: the stage's accessible name is the story text, or "Photo" / "Video" plus the caption; the bars are aria-hidden;
//     every control is a button in Tab order; #story-live (always present, polite) says the person and position once per story.
(() => {
  const by = (id) => document.getElementById(id);
  const list = by('stories'), root = by('story-viewer'), stage = by('story-stage'), bars = by('story-bars'), bridge = window.msgr;
  if (!list || !root || !stage || !bars || !bridge) return;
  const name = by('story-name'), subtitle = by('story-subtitle'), avatar = by('story-avatar'), body = by('story-body'), text = by('story-view-text');
  const caption = by('story-caption'), picture = by('story-picture'), failure = by('story-failure'), link = by('story-view-link'), live = by('story-live');
  const pause = by('story-pause'), mute = by('story-mute'), more = by('story-more'), menu = by('story-menu'), goChat = by('story-go-chat');
  const prevButton = by('story-prev'), nextButton = by('story-next'), close = by('story-close');
  const clock = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const tints = ['', 'orange', 'green', 'blue', 'purple'];
  const initials = (title) => {
    const words = title.split(/\s+/).filter((w) => w !== ''), first = (w) => (w === undefined ? '' : Array.from(w)[0].toUpperCase());
    return words.length > 1 ? first(words[0]) + first(words[words.length - 1]) : first(words[0]);
  };
  const say = (t) => { if (live && live.textContent !== t) live.textContent = t; };

  let rowRef = null, rowName = '', count = 0, index = 0, story = null, order = [], seq = 0, generation = 0;
  let timer = null, startedAt = 0, remaining = 0, paused = false, held = false;
  const listed = () => [...by('stories-new').children, ...by('stories-viewed').children].map((n) => n.dataset.ref);
  const request = (ref) => { list.dataset.selectRequest = `${++seq}:${ref ?? ''}`; };
  const disarm = () => { if (timer !== null) clearTimeout(timer); timer = null; };
  const arm = (ms) => {
    disarm(); remaining = ms;
    if (paused || held || reduced.matches) return;
    startedAt = clock();
    timer = setTimeout(() => { timer = null; next(); }, ms);
  };
  const hold = () => { if (timer !== null) { remaining = Math.max(0, remaining - (clock() - startedAt)); disarm(); } };
  const setPaused = (on) => {
    if (paused === on) return;
    if (on) { hold(); paused = true; } else { paused = false; if (story) arm(remaining); }
    pause.setAttribute('aria-pressed', String(on));
    if (on) bars.dataset.paused = 'true'; else delete bars.dataset.paused;
  };
  const clear = () => {
    generation++; disarm(); rowRef = null; story = null; count = 0;
    root.dataset.state = 'empty'; bars.textContent = ''; stage.setAttribute('aria-label', ''); if (stage.style) stage.style.backgroundColor = '';
    for (const n of [name, subtitle, body, caption, avatar]) n.textContent = '';
    failure.hidden = true; link.hidden = true; picture.hidden = true; menu.hidden = true; more.setAttribute('aria-expanded', 'false');
  };
  const paintBars = (s) => {
    bars.textContent = '';
    for (let i = 1; i <= s.total; i++) {
      const bar = document.createElement('span'), fill = document.createElement('span');
      bar.className = 'dsv-bar'; bar.dataset.state = i < s.position ? 'seen' : i === s.position ? 'current' : 'upcoming';
      fill.className = i === s.position ? 'dsv-fill ds-run' : 'dsv-fill';
      if (i === s.position) { fill.dataset.duration = String(s.duration); if (fill.style) fill.style.animationDuration = `${s.duration}ms`; }
      bar.appendChild(fill); bars.appendChild(bar);
    }
  };
  const paintPicture = (m) => {
    const ctx = picture.getContext ? picture.getContext('2d') : null;
    if (!ctx || typeof ImageData === 'undefined') return;
    const raw = atob(m.rgba), px = new Uint8ClampedArray(raw.length);
    for (let i = 0; i < raw.length; i++) px[i] = raw.charCodeAt(i);
    picture.width = m.width; picture.height = m.height; ctx.putImageData(new ImageData(px, m.width, m.height), 0, 0); px.fill(0);
  };
  const fail = () => { failure.hidden = false; picture.hidden = true; root.dataset.state = 'failed'; say("Couldn't load this story"); arm(5000); };
  const show = async (i) => {
    const token = ++generation;
    disarm();
    const s = await bridge.invoke('stories.view', { ref: rowRef, index: i }).catch(() => null);
    if (token !== generation) return;
    if (!s || s.found !== true) { story = null; index = i; fail(); return; } // a gone index fails once; next() then moves past it
    story = s; index = i; count = s.total;
    root.dataset.state = 'showing'; root.dataset.kind = s.kind; delete root.dataset.muted; mute.setAttribute('aria-pressed', 'false');
    mute.setAttribute('aria-disabled', String(s.kind !== 'video'));
    // A text story's background is the content's own colour (main answers one of the content schema's closed values), painted
    // through the CSSOM (no style attribute, so CSP style-src 'self' holds); anything else falls back to the theme's stage.
    if (stage.style) stage.style.backgroundColor = s.kind === 'text' ? s.background : '';
    text.dataset.font = s.font || 'body';
    name.textContent = rowName; subtitle.textContent = s.subtitle; body.textContent = s.body; caption.textContent = s.caption;
    const tint = tints[parseInt(rowRef.slice(-2), 16) % tints.length] || '';
    avatar.textContent = initials(rowName); avatar.className = tint ? `dsv-avatar tint-${tint}` : 'dsv-avatar';
    stage.setAttribute('aria-label', s.kind === 'text' ? s.body : `${s.kind === 'photo' ? 'Photo' : 'Video'}${s.caption ? `, ${s.caption}` : ''}`);
    failure.hidden = true; link.hidden = !s.hasLink; picture.hidden = true; menu.hidden = true; more.setAttribute('aria-expanded', 'false');
    goChat.disabled = s.chatRef === '';
    paintBars(s);
    say(`${rowName}, ${s.position} of ${s.total}`);
    if (!s.viewed) void bridge.invoke('stories.markViewed', { storyRef: s.storyRef }).catch(() => null);
    arm(s.duration);
    if (s.kind !== 'photo') return;
    const m = await bridge.invoke('stories.media', { storyRef: s.storyRef }).catch(() => null);
    if (token !== generation) return;
    if (m && m.state === 'ready') { paintPicture(m); picture.hidden = false; } else fail();
  };
  const openRow = async (ref, at) => {
    const token = ++generation;
    disarm(); rowRef = ref; story = null;
    if (!order.includes(ref)) order = listed();
    const r = await bridge.invoke('stories.open', { ref }).catch(() => null);
    if (token !== generation || rowRef !== ref) return;
    if (!r || r.found !== true) { nextRow(1); return; }
    rowName = r.name; count = r.count;
    void show(at === 'last' ? r.count - 1 : r.start);
  };
  const nextRow = (step) => {
    const shown = listed(), at = order.indexOf(rowRef);
    for (let j = at + step; j >= 0 && j < order.length; j += step) {
      if (shown.includes(order[j])) { const ref = order[j]; void openRow(ref, step < 0 ? 'last' : 'start'); request(ref); return true; }
    }
    if (step > 0) { clear(); request(null); }
    return false;
  };
  function next() { if (rowRef === null) return; if (index + 1 < count) void show(index + 1); else nextRow(1); }
  const prev = () => { if (rowRef === null) return; if (index > 0) void show(index - 1); else if (!nextRow(-1)) void show(0); };
  const toggleMute = () => {
    if (!story || story.kind !== 'video') return;
    const on = root.dataset.muted !== 'true';
    if (on) root.dataset.muted = 'true'; else delete root.dataset.muted;
    mute.setAttribute('aria-pressed', String(on));
  };
  const toChats = () => { const chats = by('rail-chats'); if (chats) chats.click(); };
  const sync = () => {
    if (document.body.dataset.view !== 'stories') { if (rowRef !== null || story !== null) clear(); order = []; setPaused(false); return; }
    const ref = list.dataset.selected || '';
    if (ref === '') { if (rowRef !== null) clear(); return; }
    if (ref !== rowRef) void openRow(ref, 'start');
  };
  new MutationObserver(sync).observe(list, { attributes: true, attributeFilter: ['data-selected'] });
  new MutationObserver(sync).observe(document.body, { attributes: true, attributeFilter: ['data-view'] });

  const trusted = (fn) => (event) => { if (event.isTrusted) fn(event); };
  prevButton.addEventListener('click', trusted(prev));
  nextButton.addEventListener('click', trusted(next));
  close.addEventListener('click', trusted(toChats));
  pause.addEventListener('click', trusted(() => setPaused(!paused)));
  mute.addEventListener('click', trusted(toggleMute));
  more.addEventListener('click', trusted(() => { menu.hidden = !menu.hidden; more.setAttribute('aria-expanded', String(!menu.hidden)); if (!menu.hidden) goChat.focus(); }));
  goChat.addEventListener('click', trusted(() => {
    const ref = story ? story.chatRef : '';
    if (ref === '') return;
    toChats();
    const row = Array.from(by('chat-rows').children).find((r) => r.dataset.ref === ref);
    if (row) row.click();
  }));
  link.addEventListener('click', trusted(() => { if (story) void bridge.invoke('stories.openLink', { storyRef: story.storyRef }).catch(() => null); }));
  stage.addEventListener('click', trusted((event) => {
    for (let at = event.target; at && at !== stage; at = at.parentNode) if (at.tagName === 'BUTTON' || at.getAttribute?.('role') === 'menu') return;
    const rect = stage.getBoundingClientRect();
    if (event.clientX - rect.left < rect.width / 3) prev(); else next();
  }));
  document.addEventListener('keydown', (event) => {
    if (!event.isTrusted || document.body.dataset.view !== 'stories' || event.defaultPrevented) return;
    // Keys typed into a field, or anywhere in the New story dialog over this view, are that field's / dialog's, never the viewer's.
    const at = event.target, compose = by('story-compose');
    if (at?.tagName === 'INPUT' || at?.tagName === 'TEXTAREA' || at?.tagName === 'SELECT' || at?.isContentEditable === true) return;
    if (compose && !compose.hidden) return;
    if (event.key === 'Escape') { event.preventDefault(); if (!menu.hidden) { menu.hidden = true; more.setAttribute('aria-expanded', 'false'); more.focus(); } else toChats(); return; }
    if (rowRef === null) return;
    if (event.key === 'ArrowLeft') { event.preventDefault(); prev(); }
    else if (event.key === 'ArrowRight') { event.preventDefault(); next(); }
    // Space on a focused button is that button's own activation (Next story, Mute, ...), never a second pause toggle.
    else if (event.key === ' ' && event.target?.tagName !== 'BUTTON') { event.preventDefault(); setPaused(!paused); }
    else if (event.key === 'm' || event.key === 'M') toggleMute();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { held = true; hold(); } else { held = false; if (story && !paused) arm(remaining); }
  });
  clear();
})();
