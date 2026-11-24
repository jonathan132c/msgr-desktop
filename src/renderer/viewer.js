'use strict';
// The image viewer (MSGR-14.11-DESKTOP). A classic deferred script wrapped so it adds no global. Its only authority is the
// frozen window.msgr.invoke bridge over attachments.image: the main process opens the message's stored ciphertext in memory,
// has the isolated media worker decode the SANITIZED image to a rendition of at most 1600 px on its long edge, and answers raw
// RGBA (never a URL: it is painted with putImageData, so the CSP keeps default-src 'none' with no img-src) under the window
// media protection (media-protection.ts, the ONE owner of hidden / locked / unlinked, unchanged: `protected`, no pixels).
//   - Open: a trusted click, or Enter / Space (no held-key repeat), on an inline thumbnail (search.js canvas.msg-thumb) in the
//     ACTIVE transcript (#transcript) opens #viewer (role=dialog, aria-modal) and asks attachments.image by that message's
//     opaque ref. A thumbnail kept in a multi-chat preview column is inert there (multichat.js) and opens nothing.
//   - Zoom: the mouse wheel and the trackpad pinch (Chromium encodes a pinch as a wheel event with ctrlKey) scale the picture
//     between minZoom and maxZoom (also + / - / 0 on the keyboard), proportionally to the wheel's deltaY (MSGR-11.84: a plain
//     wheel scales x1.25 per 100 px, one mouse notch; a horizontal-only scroll is left to the page). The scale is the canvas's LAYOUT size (the fitted size
//     times the zoom, re-fitted when the stage resizes) and data-zoom, never a transform: the stage centres it with auto
//     margins (workspace.css), so a zoomed picture overflows only toward the scrollable end edges and every edge is reachable.
//   - Previous / next: ArrowLeft / ArrowRight (and the two header buttons) step through the transcript's images in order (the
//     messages whose thumbnail shows), each by a FRESH attachments.image ask (no pixels are kept between images); the ends stay.
//     A held arrow's repeats step nothing, and at most ONE ask is in flight: steps taken meanwhile only move the position, and
//     when the answer comes the newest image alone is asked (a superseded image is never opened or decoded in main).
//   - Keys: the listener is the document's while the viewer is open, so a click on the picture or stage (focus on the
//     tabindex=-1 dialog, or body) never cuts the keyboard off; Tab from outside comes back to the dialog's controls.
//   - Close: Escape or Close hides the viewer, zeroes and drops its pixels, and returns focus to the thumbnail of the image it
//     showed (the one that opened it, unless the arrows moved on), when that thumbnail is still in the transcript.
//   - Protection: the moment the page is hidden (visibilitychange) the pixels are zeroed and the viewer closes; while open, a
//     once-a-second tick asks the protection-only form (messageRef '') and any `protected` (or failed) answer does the same.
//     Showing a picture again always takes a new ask, which the main process answers only when revealing is allowed.
//   - Other answers show no picture and say why in #viewer-note: none (not an image this build decodes), transport / decrypt
//     (the attachment's distinct download failures) and failed (the decoder failed; open it again to retry).
// No reference artboard (named gap): the overlay reuses the workspace vocabulary (workspace.css .viewer). Text is written with
// textContent only. Signal: #viewer data-state once per step (shown | none | transport | decrypt | failed | protected | closed),
// then data-step (that step's number).
(() => {
  const by = (id) => document.getElementById(id);
  const transcript = by('transcript'), dialog = by('viewer'), stage = by('viewer-stage'), canvas = by('viewer-canvas'), note = by('viewer-note');
  const closer = by('viewer-close'), prev = by('viewer-prev'), next = by('viewer-next'), count = by('viewer-count');
  const bridge = window.msgr;
  if (!bridge || !transcript || !dialog || !stage || !canvas || !note || !closer || !prev || !next || !count) return;
  const viewEdge = 1600, minZoom = 1, maxZoom = 8, wheelStep = 1.25, guardMs = 1000;
  const notes = Object.freeze({ none: "This image can't be shown.", transport: "Couldn't download", decrypt: "Couldn't open attachment", failed: "Couldn't show the image. Open it again to retry." });
  const str = (v) => (typeof v === 'string' ? v : '');
  const clamp = (n, max) => (typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.min(max, Math.round(n))) : 0);
  let current = null, asks = 0, steps = 0, zoom = minZoom, guard = null, fetching = false;
  const signal = (state) => { dialog.dataset.state = state; dialog.dataset.step = String(++steps); };
  const say = (text) => { note.hidden = text === ''; if (note.textContent !== text) note.textContent = text; };

  /** The message node of #transcript holding `node` (null outside the active transcript). */
  const messageOf = (node) => { for (let n = node; n; n = n.parentNode) if (n.parentNode === transcript) return n; return null; };
  /** A message's inline thumbnail (search.js puts canvas.msg-thumb in the attachment block), or null. */
  const thumbOf = (m) => {
    if (m.dataset.kind !== 'attachment') return null;
    // MSGR-11.89-DESKTOP: found by class, since a quoting row's quote block now leads the bubble.
    const box = Array.from((m.className === 'msg-own' ? m : m.children[0])?.children ?? []).find((c) => c.className === 'msg-file');
    return box ? Array.from(box.children).find((c) => c.className === 'msg-thumb') ?? null : null;
  };
  /** The transcript's images in order: every message whose thumbnail shows. */
  const images = () => Array.from(transcript.children).filter((m) => thumbOf(m) !== null);
  /** The stage's content box (its client size less padding); NaN when the platform reports no layout. */
  const room = () => {
    const cs = typeof getComputedStyle === 'function' ? getComputedStyle(stage) : null, px = (v) => Number.parseFloat(v) || 0;
    return { w: Number(stage.clientWidth) - (cs ? px(cs.paddingLeft) + px(cs.paddingRight) : 0), h: Number(stage.clientHeight) - (cs ? px(cs.paddingTop) + px(cs.paddingBottom) : 0) };
  };
  /** Zoom as layout size: 1x leaves the stylesheet's fit (max 100% of the stage); above it, the fitted size times the zoom. */
  const setZoom = (z) => {
    zoom = Math.max(minZoom, Math.min(maxZoom, z)); canvas.dataset.zoom = String(zoom);
    const s = canvas.style;
    if (zoom === minZoom || canvas.width < 1 || canvas.height < 1) { s.width = ''; s.height = ''; s.maxWidth = ''; s.maxHeight = ''; return; }
    const { w, h } = room(), fit = w > 0 && h > 0 ? Math.min(1, w / canvas.width, h / canvas.height) : 1;
    s.maxWidth = 'none'; s.maxHeight = 'none'; s.width = `${canvas.width * fit * zoom}px`; s.height = `${canvas.height * fit * zoom}px`;
  };
  /** Zeroes and drops the painted pixels (the bitmap first, then its size). */
  const clearPixels = () => { canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height); canvas.width = 0; canvas.height = 0; canvas.hidden = true; setZoom(minZoom); };
  const paint = (t) => {
    const w = clamp(t.width, viewEdge), h = clamp(t.height, viewEdge);
    let bytes = null;
    try { const bin = atob(str(t.rgba)); bytes = new Uint8ClampedArray(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i); } catch { bytes = null; }
    if (w < 1 || h < 1 || bytes === null || bytes.length !== w * h * 4) return false;
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d'), img = ctx?.createImageData(w, h);
    if (!ctx || !img) return false;
    img.data.set(bytes); ctx.putImageData(img, 0, 0); bytes.fill(0); canvas.hidden = false;
    return true;
  };
  const paintNav = () => {
    const list = images(), i = list.indexOf(current);
    prev.disabled = i <= 0; next.disabled = i < 0 || i >= list.length - 1;
    const text = list.length > 1 && i >= 0 ? `${i + 1} of ${list.length}` : '';
    if (count.textContent !== text) count.textContent = text;
  };
  const stopGuard = () => { if (guard !== null) { clearTimeout(guard); guard = null; } };
  /** Closes the viewer: pixels zeroed, hidden, focus back on the shown image's thumbnail (when `refocus` and it is still there). */
  const close = (state, refocus) => {
    asks++; stopGuard(); clearPixels(); say('');
    const shown = current; current = null;
    if (!dialog.hidden) { dialog.hidden = true; signal(state); }
    const thumb = shown && transcript.contains(shown) ? thumbOf(shown) : null;
    if (refocus && thumb) thumb.focus();
  };
  const protect = () => close('protected', true);
  /** The protection tick: the protection-only ask, once a second while the viewer is open. */
  const arm = () => {
    stopGuard();
    guard = setTimeout(async () => {
      guard = null;
      if (dialog.hidden) return;
      const t = await bridge.invoke('attachments.image', { messageRef: '' }).catch(() => null);
      if (dialog.hidden) return;
      if (t === null || t.state === 'protected') { protect(); return; }
      arm();
    }, guardMs);
  };
  /** Asks for the current image, one ask at a time: an answer superseded while in flight is dropped and only the newest
   * image is asked next, so steps taken meanwhile never queue a decrypt + decode each in the main process. */
  const fetchCurrent = async () => {
    fetching = true;
    try {
      for (;;) {
        const mine = asks, m = current;
        if (m === null || dialog.hidden) return;
        const t = await bridge.invoke('attachments.image', { messageRef: str(m.dataset.messageRef) }).catch(() => null);
        if (dialog.hidden) return;
        if (mine !== asks) continue;
        if (document.hidden || t === null || t.state === 'protected') { protect(); return; }
        if (t.state === 'ready' && paint(t)) { signal('shown'); return; }
        const state = Object.hasOwn(notes, str(t.state)) ? str(t.state) : 'none';
        say(notes[state]); signal(state); return;
      }
    } finally { fetching = false; }
  };
  /** Shows message `m`'s image: a fresh ask by its opaque ref (a later step supersedes it). */
  const show = (m) => {
    ++asks;
    current = m; clearPixels(); say('');
    if (dialog.hidden) { dialog.hidden = false; closer.focus(); }
    paintNav(); arm();
    if (!fetching) void fetchCurrent();
  };
  const step = (d) => {
    const list = images(), i = list.indexOf(current), j = i + d;
    if (i < 0) { close('closed', false); return; }
    if (j >= 0 && j < list.length) void show(list[j]);
  };

  // Open: a trusted activation on a thumbnail of the ACTIVE transcript only.
  const openFrom = (event) => {
    if (event.isTrusted !== true || document.hidden) return;
    const target = event.target, m = target && target.className === 'msg-thumb' ? messageOf(target) : null;
    if (m === null || thumbOf(m) !== target) return;
    event.preventDefault();
    void show(m);
  };
  transcript.addEventListener('click', openFrom);
  transcript.addEventListener('keydown', (event) => { if ((event.key === 'Enter' || event.key === ' ') && event.repeat !== true) openFrom(event); });

  // Zoom: wheel and pinch (ctrlKey wheel), both proportional to deltaY. MSGR-11.84: a horizontal-only scroll (deltaY 0) keeps
  // its default and zooms nothing; a plain wheel scales by wheelStep per 100 px of deltaY (one mouse notch = x1.25), so a
  // trackpad's many small events add up to the same scale instead of x1.25 each. deltaMode is pixels in Chromium.
  stage.addEventListener('wheel', (event) => {
    if (dialog.hidden || canvas.hidden) return;
    const dy = Number(event.deltaY) || 0;
    if (dy === 0) return;
    event.preventDefault();
    setZoom(event.ctrlKey === true ? zoom * Math.exp(-dy / 100) : zoom * Math.pow(wheelStep, -dy / 100));
  }, { passive: false });
  // A resized stage re-fits a zoomed picture (1x is the stylesheet's own fit).
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => { if (!dialog.hidden && zoom !== minZoom) setZoom(zoom); }).observe(stage);
  // The document's keydown, not the dialog's: a click on the picture, stage or note must not cut the keyboard off.
  document.addEventListener('keydown', (event) => {
    if (dialog.hidden) return;
    const keys = { Escape: () => close('closed', true), ArrowLeft: () => step(-1), ArrowRight: () => step(1),
      '+': () => setZoom(zoom * wheelStep), '=': () => setZoom(zoom * wheelStep), '-': () => setZoom(zoom / wheelStep), '0': () => setZoom(minZoom) };
    // A held arrow's repeats step nothing (each step would be another ask).
    if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && event.repeat === true) { event.preventDefault(); return; }
    if (event.key === 'Tab') {
      // aria-modal: Tab stays among the viewer's own enabled controls (from outside them, it comes back to the first).
      const stops = [prev, next, closer].filter((b) => !b.disabled);
      const i = stops.indexOf(event.target), to = stops[(i + (event.shiftKey ? stops.length - 1 : 1)) % stops.length] ?? closer;
      event.preventDefault(); to.focus(); return;
    }
    if (!Object.hasOwn(keys, event.key)) return;
    event.preventDefault(); keys[event.key]();
  });
  closer.addEventListener('click', () => close('closed', true));
  prev.addEventListener('click', () => step(-1));
  next.addEventListener('click', () => step(1));
  // Hidden: the pixels go at once, before anything else runs.
  document.addEventListener('visibilitychange', () => { if (document.hidden && !dialog.hidden) protect(); });
})();
