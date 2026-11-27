'use strict';
// Story viewer (MSGR-23.13-DESKTOP), the main area of design/msgr/DesktopStories.dc.html. A classic deferred script, loaded
// after stories.js and wrapped so it adds no global; text is written with textContent only, every action fires only on a
// trusted event (event.isTrusted), and its only authority is the frozen window.msgr.invoke bridge over stories.open,
// stories.story, stories.view, stories.media, stories.openLink, stories.chat (a row is named only by the list's opaque
// ref, a story by its index) and the protection-only form of attachments.thumbnail ({messageRef: ''}). Every word it shows
// but its own chrome (the age, the name, the story) is the main process's.
//   - Selection: it shows the row #stories[data-selected] names (stories.js mirrors its selection there); a selection this
//     script did not ask for (a trusted row click, entering Stories) re-captures the row order that navigation follows, so a
//     row moving from New to Viewed while it is watched does not reorder the way on. It moves the list's selection by writing
//     #stories[data-select] (a ref, or '' for none); past the last row nothing is selected and the stage is empty.
//   - A row opens at its first story not yet viewed (stories.open). Each shown story is stories.story, then ONE
//     stories.view (local only: main sends nothing), and for a photo stories.media (RGBA painted with putImageData,
//     never a URL; cleared when the page is hidden or a 1 s protection-only tick answers protected). A video is the same
//     stories.media asked again every 100 ms (250 ms paused) while it shows: each answer is the isolated host's CURRENT frame
//     (painted the same way), each ask carries {muted, paused}, so M toggles the host's audio and Space pauses its playback;
//     the asks stop with the story, the page hiding or a protected answer (main then stops the host). A failed or missing
//     picture or video shows "Couldn't load this story" and moves on after 5 s (a video's bar keeps its own duration).
//   - Progress: one aria-hidden bar per story; the current one's .ds-run fills over 5 s (text, photo) or the video's duration
//     (data-duration, read by workspace.css with attr()); the advance timer is the script's own, with a generation token so a
//     stale fire is inert. Space / Pause toggles it (#story-viewer data-paused stops the bar's animation); with
//     prefers-reduced-motion: reduce no advance timer is armed at all (workspace.css stops the bar at half).
//   - Keys (document, view stories only, never in a text field, an IME composition or an already handled event):
//     ArrowLeft / ArrowRight (and the two buttons, and a stage click in its left third / right two thirds) step stories, then
//     rows; Space pauses; M toggles a video's audio only (text / photo: nothing changes); Escape closes the menu, else the
//     viewer (the rail's Chats). No R key: replying belongs to the reply/react ticket.
//   - More options opens a menu with "Go to chat": stories.chat -> the chat list's row ref -> Chats, then that row is opened.
//   - Accessibility: #story-stage's accessible name is the story text, or "Photo" / "Video" plus the caption.
(() => {
  const by = (id) => document.getElementById(id);
  const list = by('stories'), root = by('story-viewer'), stage = by('story-stage'), bars = by('story-bars'), bridge = window.msgr;
  const ui = { name: by('story-name'), sub: by('story-sub'), avatar: by('story-avatar'), text: by('story-text'), canvas: by('story-canvas'),
    failure: by('story-failure'), caption: by('story-caption'), link: by('story-link'), pause: by('story-pause'), mute: by('story-mute'),
    more: by('story-more'), menu: by('story-menu'), chat: by('story-go-chat'), prev: by('story-prev'), next: by('story-next'), close: by('story-close') };
  if (!list || !root || !stage || !bars || !bridge || Object.values(ui).some((n) => !n)) return;
  const showMs = 5000, frameMs = 100, pausedFrameMs = 250, tints = ['', 'orange', 'green', 'blue', 'purple'];
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const clock = () => performance.now();
  const str = (v) => (typeof v === 'string' ? v : '');
  const num = (v) => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0);
  const call = (channel, payload) => bridge.invoke(channel, payload).catch(() => null);
  const initials = (title) => {
    const words = title.split(/\s+/).filter((w) => w !== ''), first = (w) => (w === undefined ? '' : Array.from(w)[0].toUpperCase());
    return words.length > 1 ? first(words[0]) + first(words[words.length - 1]) : first(words[0]);
  };
  const tint = (ref) => tints[parseInt(ref.slice(-2), 16) % tints.length] || '';
  const shownRows = () => [...by('stories-new').children, ...by('stories-viewed').children].map((n) => str(n.dataset.ref)).filter((r) => r !== '');

  let rowRef = null, name = '', count = 0, index = 0, story = null, gen = 0, paused = false, muted = false, pixels = false;
  let order = [], expected = null, seen = null, timer = null, startedAt = 0, remaining = 0, guard = null, poll = null;

  // The advance timer: ONE at a time, its generation captured, paused by remembering what is left.
  const stop = () => { if (timer !== null) { clearTimeout(timer); timer = null; } };
  const run = (ms) => {
    const token = gen;
    startedAt = clock(); remaining = ms;
    timer = setTimeout(() => { timer = null; if (token === gen && !paused) step(1); }, ms);
  };
  const arm = (ms) => { stop(); remaining = ms; if (!paused && !reduced.matches && rowRef !== null) run(ms); };
  const setPaused = (on) => {
    if (rowRef === null) return;
    if (on && timer !== null) { remaining = Math.max(0, remaining - (clock() - startedAt)); stop(); }
    paused = on;
    ui.pause.setAttribute('aria-pressed', String(on)); root.dataset.paused = String(on);
    if (!on && timer === null && !reduced.matches) run(remaining);
  };
  const toggleMute = () => {
    if (story === null || story.kind !== 'video') return; // only a video has audio: text and photo change nothing
    muted = !muted;
    ui.mute.setAttribute('aria-pressed', String(muted)); root.dataset.muted = String(muted);
  };

  // Pixels: painted from the main process's RGBA, zeroed after painting; cleared on hide / protection.
  const clearPixels = () => {
    if (guard !== null) { clearTimeout(guard); guard = null; }
    if (poll !== null) { clearTimeout(poll); poll = null; } // a video's frame asks stop with its pixels (main then stops its host)
    if (!pixels && ui.canvas.hidden) return;
    ui.canvas.getContext('2d')?.clearRect(0, 0, ui.canvas.width, ui.canvas.height);
    ui.canvas.width = 0; ui.canvas.height = 0; ui.canvas.hidden = true; pixels = false;
  };
  const watch = () => {
    if (guard !== null) return;
    guard = setTimeout(async () => {
      guard = null;
      if (!pixels) return;
      const t = await call('attachments.thumbnail', { messageRef: '' });
      if (document.hidden || t === null || t.state === 'protected') clearPixels(); else watch();
    }, 1000);
  };
  const paintPixels = (t) => {
    const w = num(t.width), h = num(t.height);
    let bytes;
    try { const bin = atob(str(t.rgba)); bytes = new Uint8ClampedArray(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i); } catch { return false; }
    if (w === 0 || h === 0 || bytes.length !== w * h * 4) { bytes.fill(0); return false; }
    ui.canvas.width = w; ui.canvas.height = h;
    const ctx = ui.canvas.getContext('2d'), img = ctx?.createImageData(w, h);
    if (!img) { bytes.fill(0); return false; }
    img.data.set(bytes); ctx.putImageData(img, 0, 0); bytes.fill(0); img.data.fill(0);
    ui.canvas.hidden = false; pixels = true; watch();
    return true;
  };

  const closeMenu = () => { if (!ui.menu.hidden) { ui.menu.hidden = true; ui.more.setAttribute('aria-expanded', 'false'); } };
  const paintBars = (ms) => {
    bars.textContent = '';
    for (let i = 0; i < count; i++) {
      const bar = document.createElement('span');
      bar.className = 'story-bar'; bar.setAttribute('aria-hidden', 'true');
      bar.dataset.state = i < index ? 'watched' : i === index ? 'current' : 'upcoming';
      if (i === index) { const fill = document.createElement('span'); fill.className = 'story-bar-run ds-run'; fill.dataset.duration = `${ms}ms`; bar.appendChild(fill); }
      bars.appendChild(bar);
    }
  };
  const fail = (token) => {
    if (token !== gen) return;
    clearPixels(); ui.failure.hidden = false; root.dataset.media = 'failed';
    // A failure moves on after 5 s; a video's bar keeps running over its own duration (its length is the producer's, not the decode's).
    if (story === null || story.kind !== 'video') { paintBars(showMs); arm(showMs); }
  };
  const paint = (s) => {
    const kind = str(s.kind), body = str(s.body), caption = str(s.caption);
    story = { kind };
    ui.name.textContent = name; ui.avatar.textContent = initials(name);
    ui.avatar.className = tint(rowRef) ? `story-head-avatar tint-${tint(rowRef)}` : 'story-head-avatar';
    ui.sub.textContent = `${str(s.age)} · ${index + 1} of ${count}`;
    stage.dataset.kind = kind;
    if (kind === 'text') { stage.dataset.background = str(s.background); stage.dataset.font = str(s.font); }
    else { stage.removeAttribute('data-background'); stage.removeAttribute('data-font'); }
    ui.text.textContent = kind === 'text' ? body : ''; ui.text.hidden = kind !== 'text';
    ui.caption.textContent = caption; ui.caption.hidden = caption === '';
    ui.link.hidden = s.link !== true; ui.failure.hidden = true; root.removeAttribute('data-media');
    const label = kind === 'text' ? body : kind === 'photo' || kind === 'video' ? `${kind === 'video' ? 'Video' : 'Photo'}${caption ? `, ${caption}` : ''}` : 'Story';
    stage.setAttribute('aria-label', label || 'Story');
    ui.mute.setAttribute('aria-disabled', String(kind !== 'video'));
  };
  // A photo is asked once; a video's current frame is asked again every frameMs (pausedFrameMs while paused) for as long as it
  // shows, each ask carrying the mute / pause state, so M and Space reach the isolated host that plays its audio.
  const media = async (token) => {
    if (poll !== null) { clearTimeout(poll); poll = null; }
    const m = await call('stories.media', { ref: rowRef, index, muted, paused });
    if (token !== gen) return;
    if (m !== null && m.state === 'ready' && paintPixels(m)) {
      root.dataset.media = 'shown';
      if (story !== null && story.kind === 'video' && !document.hidden && poll === null) {
        poll = setTimeout(() => { poll = null; if (token === gen) void media(token); }, paused ? pausedFrameMs : frameMs);
      }
      return;
    }
    if (m !== null && m.state === 'protected') { clearPixels(); root.dataset.media = 'protected'; return; }
    fail(token);
  };
  const empty = () => {
    gen++; stop(); closeMenu(); clearPixels();
    rowRef = null; story = null; count = 0; index = 0; name = '';
    bars.textContent = ''; stage.setAttribute('aria-label', 'Story'); root.dataset.state = 'empty';
  };
  const show = async (i) => {
    const token = ++gen;
    stop(); closeMenu(); clearPixels();
    const s = await call('stories.story', { ref: rowRef, index: i });
    if (token !== gen) return;
    if (s === null || s.found !== true) { moveRow(1); return; } // expired or gone since: on to the next row
    index = num(s.index); count = Math.max(index + 1, num(s.total));
    paint(s);
    const ms = s.kind === 'video' && num(s.duration) > 0 ? num(s.duration) : showMs;
    paintBars(ms); arm(ms);
    root.dataset.state = 'shown';
    void call('stories.view', { ref: rowRef, index });
    if (s.kind === 'photo' || s.kind === 'video') void media(token);
    else if (s.kind !== 'text') fail(token);
  };
  const open = async (ref, at) => {
    const token = ++gen;
    stop();
    if (ref === null) { empty(); return; }
    rowRef = ref;
    const o = await call('stories.open', { ref });
    if (token !== gen) return;
    if (o === null || o.found !== true || num(o.count) === 0) { empty(); return; }
    name = str(o.name) || 'Unknown'; count = num(o.count);
    await show(at === 'last' ? count - 1 : Math.min(num(o.index), count - 1));
  };
  /** The next / previous row in the captured order that is still listed; none forward = nothing selected. */
  const moveRow = (dir) => {
    const live = shownRows();
    if (!order.includes(rowRef)) order = live;
    let target = null;
    for (let i = order.indexOf(rowRef) + dir; i >= 0 && i < order.length; i += dir) if (live.includes(order[i])) { target = order[i]; break; }
    if (target === null && dir < 0) { void show(0); return; }
    expected = { ref: target, at: dir < 0 ? 'last' : null };
    if (target === null) empty();
    list.dataset.select = target ?? '';
  };
  const step = (dir) => {
    if (rowRef === null) return;
    if (dir > 0) { if (index + 1 < count) void show(index + 1); else moveRow(1); } else if (index > 0) void show(index - 1); else moveRow(-1);
  };
  const follow = () => {
    if (document.body.dataset.view !== 'stories') return;
    const now = str(list.dataset.selected);
    if (now === seen) return;
    seen = now;
    const ref = now === '' ? null : now, wanted = expected;
    expected = null;
    if (wanted !== null && wanted.ref === ref) { if (ref !== rowRef || ref === null) void open(ref, wanted.at); return; }
    order = shownRows(); // a choice this script did not make: the way on follows the list as shown now
    void open(ref, null);
  };
  const close = () => { empty(); by('rail-chats')?.click(); };
  const goChat = async () => {
    closeMenu();
    if (rowRef === null) return;
    const r = await call('stories.chat', { ref: rowRef });
    const chatRef = r !== null && r.found === true ? str(r.chatRef) : '';
    if (chatRef === '') return;
    close();
    [...(by('chat-rows')?.children ?? [])].find((n) => n.dataset.ref === chatRef)?.click();
  };

  new MutationObserver(follow).observe(list, { attributes: true, attributeFilter: ['data-selected'] });
  new MutationObserver(() => {
    if (document.body.dataset.view === 'stories') follow(); else { empty(); seen = null; }
  }).observe(document.body, { attributes: true, attributeFilter: ['data-view'] });
  const trusted = (node, fn) => node.addEventListener('click', (event) => { if (event.isTrusted) fn(event); });
  trusted(ui.prev, () => step(-1));
  trusted(ui.next, () => step(1));
  trusted(ui.close, close);
  trusted(ui.pause, () => setPaused(!paused));
  trusted(ui.mute, toggleMute);
  trusted(ui.more, () => {
    if (rowRef === null) return;
    const opening = ui.menu.hidden;
    ui.menu.hidden = !opening; ui.more.setAttribute('aria-expanded', String(opening));
    if (opening) ui.chat.focus();
  });
  trusted(ui.chat, () => { void goChat(); });
  trusted(ui.link, () => { if (rowRef !== null) void call('stories.openLink', { ref: rowRef, index }); });
  // The stage: its left third goes back, its right two thirds forward (never a click on one of its own controls).
  trusted(stage, (event) => {
    for (let n = event.target; n && n !== stage; n = n.parentNode) if (n.tagName === 'BUTTON' || n === ui.menu) return;
    const box = stage.getBoundingClientRect();
    if (!(box.width > 0) || typeof event.clientX !== 'number') return;
    step(event.clientX - box.left < box.width / 3 ? -1 : 1);
  });
  let spaced = false;
  document.addEventListener('keydown', (event) => {
    if (!event.isTrusted || event.defaultPrevented || event.isComposing || document.body.dataset.view !== 'stories') return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const t = event.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable === true)) return;
    const key = event.key;
    if (key === 'Escape') { event.preventDefault(); if (!ui.menu.hidden) { closeMenu(); ui.more.focus(); } else close(); return; }
    if (rowRef === null) return;
    if (key === 'ArrowLeft' || key === 'ArrowRight') { event.preventDefault(); step(key === 'ArrowLeft' ? -1 : 1); }
    else if (key === ' ' || key === 'Spacebar') { event.preventDefault(); spaced = true; if (!event.repeat) setPaused(!paused); }
    else if (key === 'm' || key === 'M') { event.preventDefault(); toggleMute(); }
  });
  // A Space handled here must not also activate the focused button on its keyup.
  document.addEventListener('keyup', (event) => { if (spaced && (event.key === ' ' || event.key === 'Spacebar')) { spaced = false; event.preventDefault(); } });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearPixels();
    else if (story !== null && (story.kind === 'photo' || story.kind === 'video') && root.dataset.media !== 'failed') void media(gen);
  });
  reduced.addEventListener?.('change', () => { if (reduced.matches) stop(); else if (!paused && rowRef !== null && timer === null) run(remaining); });
  follow();
})();
