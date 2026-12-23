'use strict';
// The app lock's cover and its Settings > Privacy "This computer" card (MSGR-16.2-DESKTOP). A classic deferred script wrapped so it adds no
// global, loaded by the workspace AND the call window. Its only authority is the frozen window.msgr.invoke bridge over lock.status /
// lock.now / lock.unlock / lock.set (the call window has the first three). The MAIN process decides EVERYTHING: whether the lock is engaged,
// whether it can be armed on this computer, whether an unlock happened, and every word shown (closed main-process copy, written with
// textContent only). This script holds no password field, no credential and no result: the Unlock button only asks main to show ONE OS prompt.
//   - Cover: while main says `locked` (lock.status, or the html data-app-lock word main's fixed no-data script sets and the bare
//     `app-lock:changed` event it dispatches), #app-lock covers the whole window, every other body child gets `inert` + aria-hidden (restored
//     on unlock) and Unlock takes focus. app-lock.css hides those children by the same attribute, so content never waits for this script.
//   - Fail open: a missing or refused lock.status leaves the page as main last said (unlocked if it never said). The AUTHORITY is main's gate,
//     which already refuses every content channel while locked; this script is only the cover.
//   - Refresh: on the event above, on focus and visibility changes and after this page's own lock.* calls; there is NO poll. Main pushes every
//     lock-state change through its fixed signal, so only availability or record changes made elsewhere wait for the next focus or visibility.
//   - Settings: the switch is DISABLED, with main's availability note, whenever the lock is not armed on this computer, so a lock that cannot
//     engage here is said out loud, never silently idle. N is a radiogroup over main's closed presets; Lock now asks lock.now.
// No reference artboard for the cover or the chooser (named gap, app-lock.css); the switch row is DesktopSettings.dc.html's.
// Signal: #app-lock data-state (locked | unlocked | asking), then data-step (that state's number).
(() => {
  const by = (id) => document.getElementById(id);
  const cover = by('app-lock'), unlock = by('app-lock-unlock'), said = by('app-lock-note');
  const bridge = window.msgr;
  if (!bridge || !cover || !unlock || !said) return;
  const root = document.documentElement;
  const sw = by('lock-switch'), label = by('lock-label'), hint = by('lock-hint'), note = by('lock-note'), options = by('lock-options'), now = by('lock-now');
  const str = (v) => (typeof v === 'string' ? v : '');
  let locked = false, steps = 0, asks = 0, asking = false, back = null, last = null;
  const touched = [];
  const signal = (state) => { cover.dataset.state = state; cover.dataset.step = String(++steps); };
  const text = (node, value) => { if (node && node.textContent !== value) node.textContent = value; };

  /** Covers (or uncovers) the window: every other body child is inert and aria-hidden while locked; what we changed is restored exactly. */
  const paintCover = (on) => {
    if (on === locked) return;
    locked = on;
    if (on) {
      back = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
      root.dataset.appLock = 'locked';
      for (const child of Array.from(document.body.children)) {
        if (child === cover || child.tagName === 'SCRIPT') continue;
        touched.push({ node: child, inert: child.inert === true, hidden: child.getAttribute('aria-hidden') });
        child.inert = true; child.setAttribute('aria-hidden', 'true');
      }
      cover.hidden = false; signal('locked'); unlock.disabled = false; unlock.focus();
      return;
    }
    root.dataset.appLock = 'unlocked';
    for (const { node, inert, hidden } of touched.splice(0)) { node.inert = inert; if (hidden === null) node.removeAttribute('aria-hidden'); else node.setAttribute('aria-hidden', hidden); }
    cover.hidden = true; text(said, ''); signal('unlocked');
    if (back && document.contains(back)) back.focus();
    back = null;
  };

  /** The Settings card from one lock.status answer (every word is main's). */
  const paintCard = (s) => {
    if (!sw) return;
    text(label, str(s.label)); text(hint, str(s.hint)); text(note, str(s.availability) === 'ready' ? '' : str(s.note));
    sw.setAttribute('aria-checked', s.enabled === true && s.armed === true ? 'true' : 'false');
    sw.disabled = s.armed !== true;
    if (now) now.disabled = s.armed !== true;
    if (!options) return;
    const minutes = str(s.presets).split(' '), words = str(s.presetLabels).split('\n');
    if (options.dataset.presets !== str(s.presets)) {
      options.dataset.presets = str(s.presets);
      options.replaceChildren(...minutes.map((m, i) => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'timer-option'; b.setAttribute('role', 'radio'); b.tabIndex = -1; b.dataset.value = m; b.textContent = words[i] ?? m;
        return b;
      }));
    }
    const list = Array.from(options.children), focused = list.includes(document.activeElement);
    for (const b of list) { b.setAttribute('aria-checked', b.dataset.value === String(s.idleMinutes) ? 'true' : 'false'); b.disabled = s.armed !== true; }
    // Roving tabindex (privacy.js's pattern): ONE tab stop, the checked preset (else the first); a poll never steals it from the focused one.
    if (!focused) { const on = list.find((b) => b.getAttribute('aria-checked') === 'true') ?? list[0]; for (const b of list) b.tabIndex = b === on ? 0 : -1; }
    options.hidden = false;
  };

  const refresh = async () => {
    const mine = ++asks;
    const s = await bridge.invoke('lock.status', {}).catch(() => null);
    if (mine !== asks) return;
    if (s === null || typeof s !== 'object') { paintCover(root.dataset.appLock === 'locked'); return; }
    last = s;
    paintCover(s.state === 'locked');
    paintCard(s);
  };
  // No poll (MSGR-11.288-DESKTOP): a hidden page asks nothing, and a visible one asks on main's signal, focus, visibility and its own lock.* calls.
  const kick = () => { if (!document.hidden) void refresh(); };

  unlock.addEventListener('click', async (event) => {
    if (event.isTrusted !== true || asking) return;
    asking = true; unlock.disabled = true; cover.setAttribute('aria-busy', 'true'); signal('asking');
    const r = await bridge.invoke('lock.unlock', {}).catch(() => null);
    asking = false; cover.removeAttribute('aria-busy');
    text(said, r !== null && typeof r === 'object' && r.state === 'locked' ? str(r.note) : r === null ? "Couldn't unlock. Try again." : '');
    await refresh();
    if (locked) { unlock.disabled = false; signal('locked'); unlock.focus(); }
  });
  if (sw) {
    sw.addEventListener('click', async (event) => {
      if (event.isTrusted !== true || last === null || sw.disabled) return;
      const r = await bridge.invoke('lock.set', { enabled: !(last.enabled === true), idleMinutes: last.idleMinutes }).catch(() => null);
      if (r !== null && r.done !== true) text(note, str(r.note));
      await refresh();
      if (r !== null && r.done !== true) text(note, str(r.note));
    });
  }
  if (options) {
    options.addEventListener('click', async (event) => {
      const choice = event.target instanceof Element ? event.target.closest('[data-value]') : null;
      if (event.isTrusted !== true || choice === null || choice.parentNode !== options || last === null || choice.disabled) return;
      const r = await bridge.invoke('lock.set', { enabled: last.enabled === true, idleMinutes: Number(choice.dataset.value) }).catch(() => null);
      await refresh();
      if (r !== null && r.done !== true) text(note, str(r.note));
    });
    // Arrow keys and Home / End move focus within the radiogroup (wrapping) with the roving tabindex; Space / Enter choose (the click above).
    options.addEventListener('keydown', (event) => {
      const list = Array.from(options.children), at = list.indexOf(event.target);
      const move = { ArrowDown: at + 1, ArrowRight: at + 1, ArrowUp: at - 1, ArrowLeft: at - 1, Home: 0, End: list.length - 1 }[event.key];
      if (move === undefined || at < 0) return;
      event.preventDefault();
      const next = list[(move + list.length) % list.length];
      for (const b of list) b.tabIndex = b === next ? 0 : -1;
      next.focus();
    });
  }
  if (now) now.addEventListener('click', async (event) => { if (event.isTrusted === true && !now.disabled) { await bridge.invoke('lock.now', {}).catch(() => null); await refresh(); } });

  // Main's no-data signal, then the page coming back to the front, all ask main again.
  document.addEventListener('app-lock:changed', kick);
  document.addEventListener('visibilitychange', kick);
  window.addEventListener('focus', kick);
  kick();
})();
