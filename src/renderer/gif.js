'use strict';
// Inline GIF playback (MSGR-14.12-DESKTOP). A classic deferred script wrapped so it adds no global. Its only authority is the
// frozen window.msgr.invoke bridge over attachments.animation: nothing is decoded here (the main process opens the stored
// ciphertext in memory and its isolated media worker composites the SANITIZED GIF's frames), and no image URL exists (the
// frames are raw RGBA painted with putImageData, so the CSP keeps default-src 'none' with no img-src).
//   - Which images play: every inline thumbnail search.js paints (canvas.msg-thumb in an ACTIVE-transcript file block) is
//     asked ONCE for its frames by its opaque message ref; the main process answers `none` for anything that is not a GIF
//     (without opening it), `ready` with every frame at one size (long edge <= 160 px, the thumbnail's), their delays and the
//     play count. A ready GIF plays IN the thumbnail's canvas on its own timer, frame by frame at the GIF's delays, and loops
//     as its NETSCAPE block says (0 = forever; a finite count stops on the last frame; no block = once), and gets a
//     Play / Pause button (button.msg-gif-play) in its file block: a pause control for the moving picture, acting ONLY on a
//     trusted activation (a click, or Enter / Space on the focused button).
//   - Reduced motion follows the OS accessibility signal (docs/product/desktop-spec.md: motion stops when the OS asks for
//     less; workspace.css's typing precedent): while (prefers-reduced-motion: reduce) matches, nothing autoplays on load,
//     receive or re-derive (the first frame stays still, with Play), only a trusted Play starts it, and the query turning on
//     mid-play stops the timer at once (turning it off starts nothing).
//   - Hidden page: document.hidden stops every timer, zeroes every held frame and clears every painted canvas at once
//     (search.js also clears and removes the thumbnails); nothing is asked while hidden. Shown again, search.js paints fresh
//     thumbnails and each is asked AGAIN (held frames are never replayed). The protection is the main process's
//     (media-protection.ts, unchanged): a `protected` answer clears the canvas and drops the frames, and search.js's 1 s
//     protection-only tick clears and removes the thumbnail canvases on its own protected answer (a separate path: a canvas
//     that leaves the transcript drops its player here).
//   - Multi-chat: only the active #transcript plays. A file block multichat.js moves into a preview column stops (frames
//     dropped, button removed; the canvas keeps the still frame it showed); handed back, it is asked again and plays.
// Signals: the file block's data-gif (playing | paused) per change, the canvas's data-frame per painted frame, and #transcript
// data-gifs once per answered ask or clear pass that changed what shows. Nothing logs.
(() => {
  const transcript = document.getElementById('transcript'), bridge = window.msgr;
  if (!bridge || !transcript) return;
  const motion = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  const reduced = () => motion !== null && motion.matches === true;
  const edge = 160, maxFrames = 500, minDelay = 20;
  const str = (v) => (typeof v === 'string' ? v : '');
  /** One player per thumbnail canvas: its frames (null until ready / once dropped), timer and position. */
  const players = new Map();
  let passes = 0;
  const signal = () => { transcript.dataset.gifs = String(++passes); };
  const fileBox = (n) => (n.dataset.kind === 'attachment' ? (n.className === 'msg-own' ? n : n.children[0])?.children[2] ?? null : null);

  /** The answer's frames re-derived (sizes, count, delays, exact RGBA length), or null. */
  const decode = (a) => {
    if (a === null || a.state !== 'ready') return null;
    const w = a.width, h = a.height, n = a.frames, delays = str(a.delays).split(' ').map(Number);
    if (![w, h, n].every(Number.isInteger) || w < 1 || h < 1 || w > edge || h > edge || n < 1 || n > maxFrames || delays.length !== n
      || !delays.every((d) => Number.isInteger(d) && d >= minDelay) || !Number.isInteger(a.plays) || a.plays < 0) return null;
    let bytes;
    try { const bin = atob(str(a.rgba)); bytes = new Uint8ClampedArray(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i); } catch { return null; }
    if (bytes.length !== w * h * 4 * n) return null;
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
    if (p.frames !== null) { p.frames.bytes.fill(0); p.frames = null; }
    if (clear) { p.canvas.getContext('2d')?.clearRect(0, 0, p.canvas.width, p.canvas.height); delete p.canvas.dataset.frame; }
    if (p.button !== null) { p.button.remove(); p.button = null; }
    delete p.box.dataset.gif;
  };
  const control = (p) => {
    const b = document.createElement('button'); b.className = 'msg-gif-play'; b.type = 'button';
    // Only the user's own activation plays or pauses (a script-made click does nothing).
    b.addEventListener('click', (event) => {
      if (event.isTrusted !== true || players.get(p.canvas) !== p || p.frames === null) return;
      if (p.playing) { stop(p); label(p); } else play(p);
    });
    p.box.appendChild(b); p.button = b;
  };
  const ask = async (p) => {
    const a = await bridge.invoke('attachments.animation', { messageRef: p.ref }).catch(() => null);
    if (players.get(p.canvas) !== p) return;
    if (document.hidden || !transcript.contains(p.canvas)) { drop(p, document.hidden); players.delete(p.canvas); return; }
    // Protected (hidden, locked or unlinked in the main process): nothing shows; search.js's tick clears the thumbnail too.
    if (a === null || a.state === 'protected') { drop(p, true); p.state = 'protected'; signal(); return; }
    const frames = decode(a);
    if (frames === null) { p.state = 'none'; return; }
    p.frames = frames; p.state = 'ready'; p.index = 0; p.played = 0;
    control(p); paint(p);
    if (!reduced()) play(p); else label(p);
    signal();
  };
  /** Players whose canvas left the active transcript stop; every new thumbnail in it is asked once. */
  const scan = () => {
    if (document.hidden) return;
    let changed = false;
    for (const [c, p] of Array.from(players)) if (!transcript.contains(c)) { drop(p, false); players.delete(c); changed = true; }
    for (const n of Array.from(transcript.children)) {
      const box = fileBox(n), c = box ? Array.from(box.children).find((k) => k.className === 'msg-thumb') : undefined;
      if (!box || c === undefined || players.has(c)) continue;
      const p = { canvas: c, box, ref: str(n.dataset.messageRef), frames: null, button: null, timer: null, playing: false, index: 0, played: 0, state: 'asking' };
      players.set(c, p);
      void ask(p);
    }
    if (changed) signal();
  };
  new MutationObserver(scan).observe(transcript, { childList: true, attributes: true, attributeFilter: ['data-thumbs', 'data-load', 'data-refreshed'] });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) { scan(); return; }
    if (players.size === 0) return;
    for (const p of players.values()) drop(p, true);
    players.clear(); signal();
  });
  motion?.addEventListener?.('change', () => { if (reduced()) for (const p of players.values()) if (p.playing) { stop(p); label(p); } });
  scan();
})();
