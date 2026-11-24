'use strict';
// Inline GIF playback (MSGR-14.12-DESKTOP). A classic deferred script wrapped so it adds no global. Its only authority is the
// frozen window.msgr.invoke bridge over attachments.animation: nothing is decoded here (the main process opens the stored
// ciphertext in memory and its isolated media worker composites the SANITIZED GIF's frames), and no image URL exists (the
// frames are raw RGBA painted with putImageData, so the CSP keeps default-src 'none' with no img-src).
//   - Which images play: inline thumbnails search.js paints (canvas.msg-thumb in an ACTIVE-transcript file block) are
//     admitted in stable transcript order within the player/byte budgets below, asked once per canvas by opaque refs;
//     excess thumbnails stay still. The main process answers `none` for anything that is not a GIF
//     (without opening it), `ready` with every frame at one size (long edge <= 160 px, the thumbnail's), their delays and the
//     play count. A ready GIF plays IN the thumbnail's canvas on its own timer, frame by frame at the GIF's delays, and loops
//     as its NETSCAPE block says (0 = forever; a finite count stops on the last frame; no block = once), and gets a
//     Play / Pause button (button.msg-gif-play) in its file block: a pause control for the moving picture, acting ONLY on a
//     trusted activation (a click, or Enter / Space on the focused button). MSGR-11.101: a ready GIF of ONE frame is a still
//     picture: painted once, with no button, no timer and no data-gif. The user's trusted Pause is remembered by the message's
//     opaque ref outside the player (at most 64 refs, oldest forgotten first), so a player recreated after a hidden page or
//     a multi-chat hand-back stays paused on its first frame until a trusted Play; a finite loop that ends on its own is not
//     a pause and plays again when recreated.
//   - Reduced motion follows the OS accessibility signal (docs/product/desktop-spec.md: motion stops when the OS asks for
//     less; workspace.css's typing precedent): while (prefers-reduced-motion: reduce) matches, nothing autoplays on load,
//     receive or re-derive (the first frame stays still, with Play), only a trusted Play starts it, and the query turning on
//     mid-play stops the timer at once (turning it off starts nothing).
//   - Hidden page: document.hidden stops every timer, zeroes every held frame and clears every painted canvas at once
//     (search.js also clears and removes the thumbnails); nothing is asked while hidden. Shown again, search.js paints fresh
//     thumbnails and eligible ones are asked AGAIN (held frames are never replayed; a user-paused one stays paused). Pending calls retain reservations
//     through disposal and are cancelled by opaque request ref. The protection is the main process's
//     (media-protection.ts, unchanged): a `protected` answer clears the canvas and drops the frames, and search.js's 1 s
//     protection-only tick clears and removes the thumbnail canvases on its own protected answer (a separate path: a canvas
//     that leaves the transcript drops its player here).
//   - Multi-chat: only the active #transcript plays. A file block multichat.js moves into a preview column stops (frames
//     dropped, button removed; the canvas keeps the still frame it showed); handed back, it is asked again and plays (unless
//     the user paused it).
// Signals: the file block's data-gif (playing | paused; unset for a single-frame still) per change, the canvas's data-frame per painted frame, and #transcript
// data-gifs once per answered ask or clear pass that changed what shows. Nothing logs.
(() => {
  const transcript = document.getElementById('transcript'), bridge = window.msgr;
  if (!bridge || !transcript) return;
  const motion = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  const reduced = () => motion !== null && motion.matches === true;
  // MSGR-11.130: eight retained players; two unresolved calls; held RGBA + worst-case pending reservations <= 32 MiB.
  // Main separately admits before opening/decrypting (2 active + 8 metadata-only waiters). Deferred thumbnails stay still.
  const edge = 160, maxFrames = 500, minDelay = 20, maxAnswer = 16 * 1_048_576, byteBudget = 32 * 1_048_576, maxPlayers = 8, maxLoads = 2;
  const str = (v) => (typeof v === 'string' ? v : '');
  /** One player per thumbnail canvas: its frames (null until ready / once dropped), timer and position. */
  const players = new Map();
  // MSGR-11.101: the user's explicit Pause, by opaque message ref, OUTSIDE the disposable players (a hide / show or a multi-chat
  // hand-back recreates them). Insertion-ordered and bounded: past maxPaused the oldest intent is forgotten (that GIF autoplays).
  const pausedRefs = new Set(), maxPaused = 64;
  const intend = (ref, paused) => {
    if (ref === '') return;
    pausedRefs.delete(ref);
    if (!paused) return;
    pausedRefs.add(ref);
    if (pausedRefs.size > maxPaused) pausedRefs.delete(pausedRefs.values().next().value);
  };
  // Unresolved invocations outlive disposed players. Hiding MUST NOT reset this accounting or the frame reservations.
  const attempted = new WeakSet();
  let passes = 0, pending = 0, heldBytes = 0;
  const signal = () => { transcript.dataset.gifs = String(++passes); };
  // MSGR-11.89-DESKTOP: the file block found by class, since a quoting row's quote block now leads the bubble.
  const fileBox = (n) => (n.dataset.kind === 'attachment'
    ? Array.from((n.className === 'msg-own' ? n : n.children[0])?.children ?? []).find((c) => c.className === 'msg-file') ?? null : null);

  /** The answer's frames re-derived (sizes, count, delays, exact RGBA length), or null. */
  const decode = (a) => {
    if (a === null || a.state !== 'ready') return null;
    const w = a.width, h = a.height, n = a.frames, delays = str(a.delays).split(' ').map(Number);
    if (![w, h, n].every(Number.isInteger) || w < 1 || h < 1 || w > edge || h > edge || n < 1 || n > maxFrames || delays.length !== n
      || !delays.every((d) => Number.isInteger(d) && d >= minDelay) || !Number.isInteger(a.plays) || a.plays < 0) return null;
    const length = w * h * 4 * n, encoded = str(a.rgba);
    // Validate the encoded size BEFORE atob/typed-array allocation (one answer cannot exceed its reservation).
    if (length > maxAnswer || encoded.length !== Math.ceil(length / 3) * 4) return null;
    let bytes;
    try {
      const bin = atob(encoded);
      if (bin.length !== length) return null;
      bytes = new Uint8ClampedArray(length); for (let i = 0; i < length; i++) bytes[i] = bin.charCodeAt(i);
    } catch { bytes?.fill(0); return null; }
    return { w, h, n, delays, plays: a.plays, bytes };
  };
  const paint = (p) => {
    const { w, h } = p.frames, c = p.canvas;
    if (c.width !== w) c.width = w;
    if (c.height !== h) c.height = h;
    const ctx = c.getContext('2d'), img = ctx?.createImageData(w, h);
    if (!ctx || !img) return;
    img.data.set(p.frames.bytes.subarray(p.index * w * h * 4, (p.index + 1) * w * h * 4)); ctx.putImageData(img, 0, 0); img.data.fill(0);
    c.dataset.frame = String(p.index);
  };
  const label = (p) => {
    if (p.button !== null) {
      const text = p.playing ? 'Pause' : 'Play';
      if (p.button.textContent !== text) p.button.textContent = text;
      p.button.setAttribute('aria-label', `${text} GIF`);
    }
    const state = p.playing ? 'playing' : 'paused';
    if (p.box.dataset.gif !== state) p.box.dataset.gif = state;
  };
  const stop = (p) => { if (p.timer !== null) { clearTimeout(p.timer); p.timer = null; } p.playing = false; };
  /** The next frame after its own delay; at the end it wraps to the first (another play) or, its plays done, stays on the last. */
  const schedule = (p) => {
    p.timer = setTimeout(() => {
      p.timer = null;
      if (!p.playing || p.frames === null || document.hidden) return;
      let next = p.index + 1;
      if (next >= p.frames.n) {
        p.played++;
        if (p.frames.plays !== 0 && p.played >= p.frames.plays) { p.playing = false; label(p); return; }
        next = 0;
      }
      p.index = next; paint(p); schedule(p);
    }, p.frames.delays[p.index]);
  };
  const play = (p) => {
    if (p.frames === null || p.playing || document.hidden) return;
    if (p.frames.plays !== 0 && p.played >= p.frames.plays) { p.played = 0; p.index = 0; paint(p); }
    p.playing = true; schedule(p); label(p);
  };
  /** Stops the player and forgets its frames (zeroed); `clear` also clears the canvas's pixels. Its button goes. */
  const drop = (p, clear) => {
    stop(p);
    if (p.frames !== null) { heldBytes -= p.frames.bytes.length; p.frames.bytes.fill(0); p.frames = null; }
    if (p.loading && !p.cancelled) {
      p.cancelled = true;
      void bridge.invoke('attachments.animation', { messageRef: '', requestRef: p.requestRef, cancel: true }).catch(() => null);
    }
    if (clear) { p.canvas.getContext('2d')?.clearRect(0, 0, p.canvas.width, p.canvas.height); delete p.canvas.dataset.frame; }
    if (p.button !== null) { p.button.remove(); p.button = null; }
    delete p.box.dataset.gif;
  };
  const control = (p) => {
    const b = document.createElement('button'); b.className = 'msg-gif-play'; b.type = 'button';
    // Only the user's own activation plays or pauses (a script-made click does nothing).
    b.addEventListener('click', (event) => {
      if (event.isTrusted !== true || players.get(p.canvas) !== p || p.frames === null) return;
      // Only this explicit choice records intent (a finite loop ending on its own timer records nothing).
      if (p.playing) { stop(p); label(p); intend(p.ref, true); } else { intend(p.ref, false); play(p); }
    });
    p.box.appendChild(b); p.button = b;
  };
  const ask = async (p) => {
    pending++;
    try {
      const a = await bridge.invoke('attachments.animation', { messageRef: p.ref, requestRef: p.requestRef, cancel: false }).catch(() => null);
      p.loading = false;
      // Stale replies are rejected BEFORE allocating any renderer frames, controls or timers.
      if (players.get(p.canvas) !== p) return;
      if (document.hidden || !transcript.contains(p.canvas)) { drop(p, document.hidden); players.delete(p.canvas); attempted.delete(p.canvas); return; }
      if (a === null || a.state === 'protected') { drop(p, true); players.delete(p.canvas); signal(); return; }
      const frames = decode(a);
      if (frames === null) { players.delete(p.canvas); return; }
      p.frames = frames; heldBytes += frames.bytes.length; p.index = 0; p.played = 0;
      // MSGR-11.101: a single frame is a still picture: painted, no Play / Pause, no timer, no data-gif.
      if (frames.n === 1) { paint(p); signal(); return; }
      control(p); paint(p);
      if (!reduced() && !pausedRefs.has(p.ref)) play(p); else label(p);
      signal();
    } finally { p.loading = false; pending--; scan(); }
  };
  /** Stable transcript order: no eviction churn or retained candidate queue; freed capacity re-scans the current DOM. */
  const scan = () => {
    if (document.hidden) return;
    let changed = false;
    for (const [c, p] of Array.from(players)) if (!transcript.contains(c)) { drop(p, false); players.delete(c); attempted.delete(c); changed = true; }
    for (const n of Array.from(transcript.children)) {
      if (players.size >= maxPlayers || pending >= maxLoads || heldBytes + (pending + 1) * maxAnswer > byteBudget) break;
      const box = fileBox(n), c = box ? Array.from(box.children).find((k) => k.className === 'msg-thumb') : undefined;
      if (!box || c === undefined || attempted.has(c)) continue;
      const p = { canvas: c, box, ref: str(n.dataset.messageRef), requestRef: window.crypto.randomUUID().replaceAll('-', ''), loading: true, cancelled: false,
        frames: null, button: null, timer: null, playing: false, index: 0, played: 0 };
      attempted.add(c); players.set(c, p);
      void ask(p);
    }
    if (changed) signal();
  };
  // MSGR-11.151-DESKTOP: no scroll listener. Admission ignores the viewport, so scrolling cannot change eligibility; freed
  // capacity is re-scanned by ask()'s finally, this observer, becoming visible and the initial scan below.
  new MutationObserver(scan).observe(transcript, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-thumbs', 'data-load', 'data-refreshed'] });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) { scan(); return; }
    if (players.size === 0) return;
    for (const p of players.values()) { drop(p, true); attempted.delete(p.canvas); }
    players.clear(); signal();
  });
  motion?.addEventListener?.('change', () => { if (reduced()) for (const p of players.values()) if (p.playing) { stop(p); label(p); } });
  scan();
})();
