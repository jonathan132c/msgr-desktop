'use strict';
// Story viewer (MSGR-23.13-DESKTOP): the Stories view's main area (design/msgr/DesktopStories.dc.html; story-viewer.css). A classic
// deferred script wrapped so it adds no global; text is written with textContent only and every pointer and key action fires
// only on a trusted event. Its only authority is the frozen window.msgr.invoke bridge over stories.open / view / markViewed / media / openLink
// and (MSGR-23.7-DESKTOP) stories.reply / react. Viewing sends nothing: only a trusted Enter in the Reply field (R focuses it) or a trusted
// click on a React button asks main for ONE 1:1 envelope to the story's author; the field's focus holds the progress like Pause (blur resumes it
// unless Pause still holds it), and Space / arrows / M / Esc typed in the field are the field's own (Esc leaves it, never closes the viewer).
// (opaque row and story refs; every word it shows is the main process's: name, subtitle, body, caption) and the existing
// attachments.thumbnail protection-only form (messageRef '': a state word, never pixels).
//   - Selection handshake with stories.js, which stays the ONE owner of the list's selection: stories.js writes the selected row's
//     ref to #stories[data-selected] ('' for none); this script asks for a change by writing #stories[data-select-request]
//     "<n>:<ref>" ("<n>:" = nothing selected), which stories.js applies. A row is played oldest first from its first unviewed story.
//   - Playback: one setTimeout at a time, re-armed per story: a text or photo story for 5 s, a video for the duration main answers
//     (the current bar's .ds-run fills over that time). Space / Pause holds it until Space again; a hidden page and an open More options menu hold it too;
//     (prefers-reduced-motion: reduce) arms nothing (story-viewer.css stops .ds-run at half). A story is marked viewed (locally,
//     stories.markViewed) when it is shown. A photo's pixels come from stories.media (painted with putImageData, no URL); any
//     failure shows "Couldn't load this story" alone and moves on after 5 s (a pause or hide during it holds those 5 s, never
//     drops them). A video shows no picture (named gap: no isolated video decoder).
//   - Media protection (MSGR-23.13 round 2): the photo canvas is wiped (pixels and backing store) whenever it is not shown, the
//     page is hidden, or the once-a-second protection-only ask (attachments.thumbnail messageRef '', media-protection.ts) answers
//     protected (screen locked, computer unlinked); it is painted again only from a fresh stories.media `ready` answer.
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
  // MSGR-23.7-DESKTOP: the Reply field and the three React buttons (absent in a harness that predates them: the viewer then plays as before).
  const replyBar = by('story-reply-bar'), replyField = by('story-reply'), reactButtons = replyBar ? Array.from(replyBar.querySelectorAll('.dsv-react')) : [];
  const clock = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  // MSGR-23.13 round 2 nit declined: the tints, initials() and the tint-from-ref rule mirror stories.js / chats.js. Each renderer
  // script is a self-contained classic IIFE with no shared module to load them from; a fourth script only for three lines would
  // add a global, which these scripts avoid. The three copies must stay identical (the row's avatar colour matches the header's).
  const tints = ['', 'orange', 'green', 'blue', 'purple'];
  const initials = (title) => {
    const words = title.split(/\s+/).filter((w) => w !== ''), first = (w) => (w === undefined ? '' : Array.from(w)[0].toUpperCase());
    return words.length > 1 ? first(words[0]) + first(words[words.length - 1]) : first(words[0]);
  };
  const say = (t) => { if (live && live.textContent !== t) live.textContent = t; };

  let rowRef = null, rowName = '', count = 0, index = 0, story = null, order = [], seq = 0, generation = 0;
  // menuHeld: an open More options menu holds the timer (apart from the user's Pause), so no story changes under it.
  // replyHeld (MSGR-23.7): the Reply field has focus, which holds the timer apart from the user's Pause; sending / reacting are the in-flight guards.
  let timer = null, startedAt = 0, remaining = 0, paused = false, held = false, menuHeld = false, replyHeld = false, sending = false, reacting = false, guard = null, asks = 0;
  const guardMs = 1000;
  const listed = () => [...by('stories-new').children, ...by('stories-viewed').children].map((n) => n.dataset.ref);
  const request = (ref) => { list.dataset.selectRequest = `${++seq}:${ref ?? ''}`; };
  const disarm = () => { if (timer !== null) clearTimeout(timer); timer = null; };
  const arm = (ms) => {
    disarm(); remaining = ms;
    if (paused || held || menuHeld || replyHeld || reduced.matches) return;
    startedAt = clock();
    timer = setTimeout(() => { timer = null; next(); }, ms);
  };
  const hold = () => { if (timer !== null) { remaining = Math.max(0, remaining - (clock() - startedAt)); disarm(); } };
  // A timer is owed while a story or a failure is on screen (a "not found" failure has no story, yet still moves on after 5 s).
  const owed = () => rowRef !== null && (story !== null || root.dataset.state === 'failed');
  const setPaused = (on) => {
    if (paused === on) return;
    if (on) { hold(); paused = true; } else { paused = false; if (owed()) arm(remaining); }
    pause.setAttribute('aria-pressed', String(on));
    if (on) bars.dataset.paused = 'true'; else delete bars.dataset.paused;
  };
  // Closes the menu and drops its hold without arming (a story change or reset arms, or empties, on its own).
  const shutMenu = () => { menu.hidden = true; more.setAttribute('aria-expanded', 'false'); menuHeld = false; };
  // The user opens / closes More options: opening holds the timer (the elapsed time banked), closing resumes what was left.
  const setMenu = (open) => {
    if (!open) { const was = menuHeld; shutMenu(); if (was && owed()) arm(remaining); return; }
    menu.hidden = false; more.setAttribute('aria-expanded', 'true'); menuHeld = true; hold();
  };
  const stopGuard = () => { if (guard !== null) clearTimeout(guard); guard = null; };
  // Wipes the photo: its pixels AND the canvas's backing store (width 0, as viewer.js / call.js do), then hides it.
  const scrub = () => {
    stopGuard(); asks++;
    const ctx = picture.getContext ? picture.getContext('2d') : null;
    if (ctx) ctx.clearRect(0, 0, picture.width, picture.height);
    picture.width = 0; picture.height = 0; picture.hidden = true;
  };
  // Nothing of the previous story stays on the stage (its text, bars, colour, kind, accessible name, link or menu).
  const resetStage = () => {
    scrub(); bars.textContent = ''; stage.setAttribute('aria-label', ''); if (stage.style) stage.style.backgroundColor = '';
    for (const n of [subtitle, body, caption]) n.textContent = '';
    delete root.dataset.kind; link.hidden = true; shutMenu();
  };
  // The reply field's focus holds the bars (data-held, the CSS pause) and the timer; blur resumes what was left unless Pause / the menu / a hidden page still holds it.
  const setReplyHeld = (on) => {
    if (replyHeld === on) return;
    replyHeld = on;
    if (on) { hold(); bars.dataset.held = 'true'; return; }
    delete bars.dataset.held;
    if (owed() && !paused) arm(remaining);
  };
  const clear = () => {
    generation++; disarm(); rowRef = null; story = null; count = 0;
    if (replyField) { replyField.value = ''; if (document.activeElement === replyField) replyField.blur(); }
    replyHeld = false; delete bars.dataset.held;
    resetStage(); root.dataset.state = 'empty';
    for (const n of [name, avatar]) n.textContent = '';
    failure.hidden = true;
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
  const fail = () => { scrub(); failure.hidden = false; root.dataset.state = 'failed'; say("Couldn't load this story"); arm(5000); };
  // While a photo is painted, the protection-only ask once a second (attachments.thumbnail messageRef '': media-protection.ts,
  // no pixels, as viewer.js asks): protected (locked / unlinked) or no answer wipes it; once protection lifts, the photo is
  // asked afresh and painted only from a new `ready` answer.
  const watch = (token, s) => {
    stopGuard();
    guard = setTimeout(async () => {
      guard = null;
      if (token !== generation || document.hidden) return;
      const t = await bridge.invoke('attachments.thumbnail', { messageRef: '' }).catch(() => null);
      if (token !== generation || document.hidden) return;
      if (t === null || t.state === 'protected') { scrub(); watch(token, s); return; }
      if (picture.hidden) void loadPhoto(token, s); else watch(token, s);
    }, guardMs);
  };
  const loadPhoto = async (token, s) => {
    stopGuard();
    const mine = ++asks;
    const m = await bridge.invoke('stories.media', { storyRef: s.storyRef }).catch(() => null);
    if (token !== generation || mine !== asks || document.hidden) return; // superseded, or hidden meanwhile (shown again asks afresh)
    if (m && m.state === 'ready') { paintPicture(m); picture.hidden = false; watch(token, s); } else fail();
  };
  // MSGR-23.7: per story the field is cleared, named by main's placeholder ("Reply to <first name>…") and enabled only when main says the author can be replied to.
  const paintReply = (s) => {
    if (!replyBar || !replyField) return;
    replyField.value = '';
    const name = typeof s.replyName === 'string' ? s.replyName : '', can = s.canReply === true;
    replyField.placeholder = name || 'Reply…';
    replyField.setAttribute('aria-label', name ? name.slice(0, -1) : 'Reply to this story');
    if (!can && document.activeElement === replyField) { replyField.blur(); setReplyHeld(false); } // a disabled field never reports its own blur
    replyField.disabled = !can;
    for (const b of reactButtons) b.disabled = !can;
    if (can) delete replyBar.dataset.disabled; else replyBar.dataset.disabled = 'true';
  };
  const show = async (i) => {
    const token = ++generation;
    disarm();
    const s = await bridge.invoke('stories.view', { ref: rowRef, index: i }).catch(() => null);
    if (token !== generation) return;
    if (!s || s.found !== true) { story = null; index = i; resetStage(); fail(); return; } // a gone index fails once; next() then moves past it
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
    scrub(); failure.hidden = true; link.hidden = !s.hasLink; shutMenu();
    goChat.disabled = s.chatRef === '';
    paintReply(s);
    paintBars(s);
    say(`${rowName}, ${s.position} of ${s.total}`);
    if (!s.viewed) void bridge.invoke('stories.markViewed', { storyRef: s.storyRef }).catch(() => null);
    arm(s.duration);
    if (s.kind === 'photo' && !document.hidden) await loadPhoto(token, s);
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
  more.addEventListener('click', trusted(() => { setMenu(menu.hidden); if (!menu.hidden) goChat.focus(); }));
  goChat.addEventListener('click', trusted(() => {
    const ref = story ? story.chatRef : '';
    if (ref === '') return;
    toChats();
    const row = Array.from(by('chat-rows').children).find((r) => r.dataset.ref === ref);
    if (row) row.click();
  }));
  link.addEventListener('click', trusted(() => { if (story) void bridge.invoke('stories.openLink', { storyRef: story.storyRef }).catch(() => null); }));
  stage.addEventListener('click', trusted((event) => {
    for (let at = event.target; at && at !== stage; at = at.parentNode) if (at.tagName === 'BUTTON' || at.tagName === 'INPUT' || at.id === 'story-reply-bar' || at.getAttribute?.('role') === 'menu') return;
    const rect = stage.getBoundingClientRect();
    if (event.clientX - rect.left < rect.width / 3) prev(); else next();
  }));
  document.addEventListener('keydown', (event) => {
    if (!event.isTrusted || document.body.dataset.view !== 'stories' || event.defaultPrevented) return;
    // Keys typed into a field, or anywhere in the New story dialog over this view, are that field's / dialog's, never the viewer's.
    const at = event.target, compose = by('story-compose');
    if (at?.tagName === 'INPUT' || at?.tagName === 'TEXTAREA' || at?.tagName === 'SELECT' || at?.isContentEditable === true) return;
    if (compose && !compose.hidden) return;
    if (event.key === 'Escape') { event.preventDefault(); if (!menu.hidden) { setMenu(false); more.focus(); } else toChats(); return; }
    if (rowRef === null) return;
    if (event.key === 'ArrowLeft') { event.preventDefault(); prev(); }
    else if (event.key === 'ArrowRight') { event.preventDefault(); next(); }
    // Space pauses even on a focused button (Chromium focuses a clicked one); preventDefault stops that button's own activation, so
    // it is ONE toggle. Only an item of the open More menu keeps Space as its activation.
    else if (event.key === ' ' && !(at?.getAttribute?.('role') === 'menuitem' && !menu.hidden)) { event.preventDefault(); setPaused(!paused); }
    else if (event.key === 'm' || event.key === 'M') toggleMute();
    // R focuses the Reply field; preventDefault keeps the 'r' itself out of it (Chromium delivers a key's character to the field that gains focus during it).
    else if ((event.key === 'r' || event.key === 'R') && !event.ctrlKey && !event.metaKey && !event.altKey && story !== null && replyField && !replyField.disabled) { event.preventDefault(); replyField.focus(); }
  });
  // MSGR-23.7: the field and the buttons. Only a trusted Enter (not while composing, not modified) with text sends ONE reply; only a trusted click on a button reacts.
  const said = { queued: 'Reply sent', waiting: 'Reply will send when you are online', held: 'Reply held until the safety number is accepted' };
  const sendReply = async () => {
    const s = story, text = replyField.value;
    if (s === null || sending || text.trim() === '') return;
    sending = true; replyBar.setAttribute('aria-busy', 'true');
    const answer = await bridge.invoke('stories.reply', { storyRef: s.storyRef, text }).catch(() => null);
    sending = false; replyBar.removeAttribute('aria-busy');
    const state = answer && typeof answer.state === 'string' ? answer.state : 'unavailable';
    if (Object.hasOwn(said, state)) { if (story === s) replyField.value = ''; say(said[state]); } else say("Couldn't send your reply");
  };
  const sendReact = async (emoji) => {
    const s = story;
    if (s === null || reacting) return;
    reacting = true; replyBar.setAttribute('aria-busy', 'true');
    const answer = await bridge.invoke('stories.react', { storyRef: s.storyRef, emoji }).catch(() => null);
    reacting = false; if (!sending) replyBar.removeAttribute('aria-busy');
    const state = answer && typeof answer.state === 'string' ? answer.state : 'unavailable';
    say(Object.hasOwn(said, state) ? `Reacted ${emoji}` : "Couldn't send your reaction");
  };
  if (replyBar && replyField) {
    replyField.addEventListener('focus', () => setReplyHeld(true));
    replyField.addEventListener('blur', () => setReplyHeld(false));
    replyField.addEventListener('keydown', (event) => {
      if (!event.isTrusted) return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation?.(); replyField.blur(); return; } // leaves the field, never closes the viewer
      if (event.key === 'Enter' && !event.isComposing && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) { event.preventDefault(); void sendReply(); }
    });
    for (const b of reactButtons) b.addEventListener('click', trusted(() => { void sendReact(b.dataset.emoji ?? ''); }));
  }
  document.addEventListener('visibilitychange', () => {
    // Hidden: the timer holds and a painted photo is wiped at once; shown again: the timer resumes and a photo is asked afresh.
    if (document.hidden) { held = true; hold(); scrub(); return; }
    held = false;
    if (owed() && !paused) arm(remaining);
    if (story && story.kind === 'photo' && root.dataset.state === 'showing') void loadPhoto(generation, story);
  });
  clear();
})();
