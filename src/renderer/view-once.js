'use strict';
// The view-once viewer (MSGR-14.14-DESKTOP). A classic deferred script wrapped so it adds no global. Its only authority is the frozen
// window.msgr.invoke bridge over viewOnce.status / viewOnce.open: the main process decides EVERYTHING (the MSGR-12.2 conservative
// protection policy, the window media protection, the chat lock, the one-time consume record, the isolated decode) and answers a closed
// state word, its own closed copy (`note`) and, only for `ready`, raw RGBA (never a URL: it is painted with putImageData, so the CSP keeps
// default-src 'none' with no img-src). Nothing is stored, cached or thumbnailed here: no localStorage, no object URL, no blob.
//   - Open: a trusted click (or Enter / Space on the focused button, which the browser turns into a trusted click) on a view-once tile's
//     Open button in the ACTIVE transcript (#transcript) opens #view-once (role=dialog, aria-modal) and asks viewOnce.open ONCE by the
//     message's opaque ref. A tile kept in a multi-chat preview column is inert there (multichat.js). A tile already opened shows no Open
//     button; an activation of its block asks only viewOnce.status and says what main answered (consumed), or that it could not show it
//     (state failed, no Try again) when the bridge call failed. MSGR-11.287-DESKTOP: the preload sends viewOnce.open only after the trusted click.
//   - ONE ask: the answer is final. A retry (the dialog's Try again) is offered only for an answer that consumed nothing: transport,
//     decrypt, failed, and protected before the item was consumed; a refused item (protection unknown / unsupported) offers none.
//   - No zoom persistence, no previous / next: the dialog never steps to another view-once item.
//   - Close: Escape or Close hides the dialog, zeroes and drops the bitmap, and the tile reads "Opened".
//   - Protection: the picture is dropped and the dialog closes (data-state protected) the moment the page is hidden (visibilitychange),
//     at once on the main process's no-payload `view-once:clear` event (lock, unlink, revocation, idle expiry, hide: main runs one fixed
//     literal that dispatches a bare DOM event, carrying no data and granting no authority; the preload has no listener), and, as a backstop, on a 250 ms tick of the
//     protection-only status form (viewOnce.status with messageRef '') answering protected or failing.
// No reference artboard (named gap): view-once.css reuses the image viewer's vocabulary. Text is written with textContent only.
// Signal: #view-once data-state once per step (shown | consumed | refused | protected | transport | decrypt | failed | none | closed),
// then data-step (that step's number).
(() => {
  const by = (id) => document.getElementById(id);
  const transcript = by('transcript'), dialog = by('view-once'), stage = by('view-once-stage'), canvas = by('view-once-canvas'), note = by('view-once-note');
  const closer = by('view-once-close'), retry = by('view-once-retry');
  const bridge = window.msgr;
  if (!bridge || !transcript || !dialog || !stage || !canvas || !note || !closer || !retry) return;
  const viewEdge = 1600, tickMs = 250;
  const states = Object.freeze(['shown', 'consumed', 'refused', 'protected', 'transport', 'decrypt', 'failed', 'none']);
  const retryable = Object.freeze(['transport', 'decrypt', 'failed', 'protected']);
  const str = (v) => (typeof v === 'string' ? v : '');
  const failedNote = "Couldn't show the item. Open it again to retry.";
  const clamp = (n, max) => (typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.min(max, Math.round(n))) : 0);
  let current = null, asks = 0, steps = 0, guard = null, opened = false;
  const signal = (state) => { dialog.dataset.state = state; dialog.dataset.step = String(++steps); };
  const say = (text) => { note.hidden = text === ''; if (note.textContent !== text) note.textContent = text; };

  /** The message node of #transcript holding `node` (null outside the active transcript). */
  const messageOf = (node) => { for (let n = node; n; n = n.parentNode) if (n.parentNode === transcript) return n; return null; };
  /** A view-once message's tile block and its Open button, or null. */
  const tileOf = (m) => {
    if (!m || m.dataset.kind !== 'viewOnce') return null;
    const box = Array.from((m.className === 'msg-own' ? m : m.children[0])?.children ?? []).find((c) => c.className === 'msg-file');
    return box ? { box, open: Array.from(box.children).find((c) => c.dataset?.action === 'open') ?? null } : null;
  };
  /** Zeroes and drops the painted pixels (the bitmap first, then its size). */
  const clearPixels = () => { canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height); canvas.width = 0; canvas.height = 0; canvas.hidden = true; };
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
  const stopGuard = () => { if (guard !== null) { clearTimeout(guard); guard = null; } };
  /** After the dialog consumed the item, its tile reads "Opened" at once (search.js repaints it from the next transcript revision). */
  const markOpened = (m) => {
    const tile = tileOf(m);
    if (!tile) return;
    tile.box.dataset.state = 'opened';
    const said = tile.box.children[2];
    if (said && said.textContent !== 'Opened') said.textContent = 'Opened';
    if (tile.open) tile.open.hidden = true;
  };
  /** Closes the dialog: pixels zeroed and dropped, hidden, focus back on the tile it came from. */
  const close = (state) => {
    asks++; stopGuard(); clearPixels(); say(''); retry.hidden = true;
    const shown = current; current = null;
    if (opened && shown) markOpened(shown); // a picture crossed (or the item was already consumed): the tile reads Opened, whatever closed it
    opened = false;
    if (!dialog.hidden) { dialog.hidden = true; signal(state); }
    const tile = shown && transcript.contains(shown) ? tileOf(shown) : null;
    if (tile) { const back = tile.open && !tile.open.hidden ? tile.open : tile.box; if (back === tile.box) tile.box.tabIndex = -1; back.focus(); }
  };
  const protect = () => { if (!dialog.hidden) close('protected'); };
  /** The protection tick: the protection-only ask every tickMs while a picture shows. */
  const arm = () => {
    stopGuard();
    guard = setTimeout(async () => {
      guard = null;
      if (dialog.hidden || canvas.hidden) return;
      const t = await bridge.invoke('viewOnce.status', { messageRef: '' }).catch(() => null);
      if (dialog.hidden) return;
      if (t === null || t.state === 'protected') { protect(); return; }
      arm();
    }, tickMs);
  };
  /** The ONE ask of viewOnce.open for message `m` (a retry is a fresh call of this, offered only after a no-consume answer). */
  const ask = async (m) => {
    const mine = ++asks;
    current = m; clearPixels(); say(''); retry.hidden = true; dialog.setAttribute('aria-busy', 'true');
    if (dialog.hidden) { dialog.hidden = false; closer.focus(); }
    let t = null;
    try { t = await bridge.invoke('viewOnce.open', { messageRef: str(m.dataset.messageRef) }).catch(() => null); } finally { dialog.removeAttribute('aria-busy'); }
    if (dialog.hidden || mine !== asks) return;
    if (document.hidden) { protect(); return; }
    if (t !== null && t.state === 'ready' && paint(t)) { opened = true; signal('shown'); arm(); return; }
    const state = t !== null && states.includes(str(t.state)) && t.state !== 'shown' ? str(t.state) : 'failed';
    if (state === 'consumed') opened = true;
    say(t !== null ? str(t.note) : failedNote); retry.hidden = !retryable.includes(state);
    signal(state);
  };
  /** Asks only the status of an already opened tile and says what main answered (no picture, nothing consumed). */
  const inspect = async (m) => {
    const mine = ++asks;
    current = m; clearPixels(); retry.hidden = true;
    if (dialog.hidden) { dialog.hidden = false; closer.focus(); }
    const t = await bridge.invoke('viewOnce.status', { messageRef: str(m.dataset.messageRef) }).catch(() => null);
    if (dialog.hidden || mine !== asks) return;
    // MSGR-11.287-DESKTOP nit 3: a failed status call says so (the same sentence the ask shows) instead of leaving an empty dialog; no Try
    // again here, because the item is spent and a retry would ask viewOnce.open.
    if (t === null) { say(failedNote); signal('failed'); return; }
    const state = states.includes(str(t.state)) ? str(t.state) : 'none';
    say(str(t.note)); signal(state);
  };

  // Open: a trusted activation on a tile of the ACTIVE transcript only.
  transcript.addEventListener('click', (event) => {
    if (event.isTrusted !== true || document.hidden) return;
    const target = event.target, m = messageOf(target), tile = tileOf(m);
    if (!tile || !tile.box.contains(target)) return;
    if (target.dataset?.action === 'retry' || target.dataset?.action === 'save') return;
    event.preventDefault();
    if (tile.box.dataset.state === 'opened') { void inspect(m); return; }
    if (tile.open === target) void ask(m);
  });
  retry.addEventListener('click', (event) => { if (event.isTrusted === true && current !== null && !document.hidden) void ask(current); });
  closer.addEventListener('click', () => close('closed'));
  // The document's keydown, not the dialog's: a click on the stage or note must not cut the keyboard off.
  document.addEventListener('keydown', (event) => {
    if (dialog.hidden) return;
    if (event.key === 'Escape') { event.preventDefault(); close('closed'); return; }
    if (event.key === 'Tab') {
      const stops = [retry, closer].filter((b) => !b.hidden && !b.disabled);
      const i = stops.indexOf(event.target), to = stops[(i + (event.shiftKey ? stops.length - 1 : 1)) % stops.length] ?? closer;
      event.preventDefault(); to.focus();
    }
  });
  // Hidden, or the main process's no-payload clear (lock, unlink, ...): the pixels go at once, before anything else runs.
  document.addEventListener('visibilitychange', () => { if (document.hidden) protect(); });
  document.addEventListener('view-once:clear', protect);
})();
