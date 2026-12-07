'use strict';
// Disappearing-message timers (MSGR-14.9-DESKTOP): a classic deferred script (CSP script-src 'self') wrapped so it adds no
// global. Its only authority is window.msgr.invoke over chats.timer / chats.setTimer / settings.setDefaultTimer, naming a chat
// only by the selected #chat-rows row's opaque ref (as typing.js does); the main process re-derives the ref and accepts only
// the phone's preset seconds.
//   - The header: Desktop.dc.html's meta line under the name ("disappears after <label>"; #conversation-timer-line, hidden
//     while the timer is off) and the timer button (#conversation-timer-button, shown only for a chat whose timer can be set
//     here: a direct chat). A TRUSTED click opens #timer-menu (menuitemradio per preset, the current one checked and focused;
//     ArrowUp / ArrowDown / Home / End move, Escape closes and returns focus, Tab / Shift+Tab close it and let focus move on);
//     the menu is placed under its trigger, end-aligned (workspace.css .timer-menu is position: fixed). Only a trusted choice
//     sends ONE chats.setTimer, and #timer-live (one always-present polite region) says the answer once. Named gap: no
//     timer-picker artboard.
//   - Settings > Disappearing messages (#timers, DesktopSettings.dc.html): the default for new chats as a radiogroup of the
//     presets, shown once a default is synced (chats.timer's default-only form, ref ''); one roving tabindex (the checked radio
//     0, the others -1); arrows move AND select, Home / End jump; only a trusted click or key sends ONE
//     settings.setDefaultTimer; #timers-status says the answer.
// MSGR-11.109-DESKTOP: no preset table, label or sentence lives here. The presets and their labels are the latest chats.timer
// answer's (`presets` / `presetLabels`, owned by src/main/disappearing.ts) and every announcement is the setter answer's own
// `announcement`; only the two failure lines are this script's. Each answered chat's header line is kept on its row
// (data-timer, which ui.js paints on a switch), so switching back to a known chat never blanks its line while it re-asks.
// Re-read on a chat switch, on becoming visible and every pollMs while visible. Text is written with textContent only.
// Signals: #conversation-timer-button data-seconds, #timers data-default, #timer-menu data-sends / #timers data-sends (requests sent).
// MSGR-18.3-DESKTOP: the contact profile's Disappearing messages row (#contact-profile-timer) is a second trusted opener of the
// SAME #timer-menu (placed under that row; Escape / a choice return focus to it); #conversation-timer-button data-label holds the
// selected chat's chats.timer label (re-read after every answer, as before), which contact-profile.js shows in that row, so this
// stays the ONE renderer caller of the timer channels.
(() => {
  const by = (id) => document.getElementById(id);
  const rows = by('chat-rows'), button = by('conversation-timer-button'), menu = by('timer-menu'), live = by('timer-live'), row = by('contact-profile-timer');
  const line = by('conversation-timer-line'), lineText = by('conversation-timer'), section = by('timers'), options = by('timers-options'), status = by('timers-status');
  if (!rows || !button || !menu || !live || !line || !lineText) return;
  const bridge = window.msgr;
  if (!bridge) return;
  const pollMs = 3000;
  const selectedRef = () => Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true')?.dataset.ref ?? '';
  const rowOf = (ref) => Array.from(rows.children).find((r) => r.dataset.ref === ref) ?? null;
  const write = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  const fit = (at, size, room) => { const r = Number(room); return Number.isFinite(r) && r > 0 ? Math.max(0, Math.min(at, r - size)) : at; };
  let shownRef = '', current = 0, asks = 0, timer = null, menuSends = 0, defaultSends = 0, presets = [], opener = button;

  /** The canonical presets from an answer: [seconds, label] pairs, adopted only when both lists line up. */
  const adopt = (t) => {
    if (t === null || typeof t.presets !== 'string' || typeof t.presetLabels !== 'string' || t.presets === '') return;
    const seconds = t.presets.split(' ').map(Number), labels = t.presetLabels.split('\n');
    if (seconds.length === labels.length && seconds.every(Number.isInteger)) presets = seconds.map((s, i) => [s, labels[i]]);
  };
  const paintHeader = (t) => {
    const on = t !== null && t.found === true && t.seconds > 0, text = on ? `disappears after ${String(t.label)}` : '';
    write(lineText, text); line.hidden = !on;
    button.hidden = !(t !== null && t.found === true && t.settable === true);
    current = t !== null && t.found === true ? t.seconds : 0; button.dataset.seconds = String(current);
    // MSGR-18.3-DESKTOP: the answer's own label ('' while unknown), which the contact profile's row shows.
    const label = t !== null && t.found === true ? String(t.label) : '';
    if (button.dataset.label !== label) button.dataset.label = label;
  };
  /** Keeps an answered chat's line on its own row (ui.js shows it at the next switch); a failed ask changes nothing. */
  const keep = (ref, t) => {
    const row = t === null ? null : rowOf(ref);
    if (row === null) return;
    if (t.found === true && t.seconds > 0) row.dataset.timer = `disappears after ${String(t.label)}`; else delete row.dataset.timer;
  };
  const radios = () => (options ? Array.from(options.children) : []);
  const rove = (list, at) => list.forEach((b, j) => { b.tabIndex = j === at ? 0 : -1; });
  const paintDefault = (d) => {
    if (!section || !options) return;
    section.hidden = !(d !== null && d.settable === true && presets.length > 0);
    if (section.hidden) return;
    section.dataset.default = String(d.defaultSeconds);
    const shown = radios();
    if (shown.length !== presets.length || shown.some((b, i) => Number(b.dataset.seconds) !== presets[i][0] || b.textContent !== presets[i][1])) {
      options.replaceChildren(...presets.map(([seconds, label]) => {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'timer-option'; b.setAttribute('role', 'radio');
        b.dataset.seconds = String(seconds); b.textContent = label; return b;
      }));
    }
    const list = radios();
    for (const b of list) b.setAttribute('aria-checked', String(Number(b.dataset.seconds) === d.defaultSeconds));
    rove(list, Math.max(0, list.findIndex((b) => b.getAttribute('aria-checked') === 'true')));
  };
  const arm = () => { if (timer === null && !document.hidden) timer = setTimeout(() => { timer = null; void ask(); }, pollMs); };
  const ask = async () => {
    const ref = selectedRef(), mine = ++asks;
    const [t, d] = await Promise.all([ref === '' ? null : bridge.invoke('chats.timer', { ref }).catch(() => null), bridge.invoke('chats.timer', { ref: '' }).catch(() => null)]);
    if (mine !== asks) return;
    adopt(d); adopt(t);
    if (ref !== '') keep(ref, t);
    if (selectedRef() === ref) { shownRef = ref; paintHeader(t); }
    paintDefault(d);
    arm();
  };

  const items = () => Array.from(menu.children);
  const closeMenu = (focus) => { if (menu.hidden) return; menu.hidden = true; opener.setAttribute('aria-expanded', 'false'); if (focus) opener.focus(); };
  /** Under the trigger, end-aligned to it, kept inside the window. */
  const place = () => {
    const r = opener.getBoundingClientRect?.();
    if (!r || !menu.style) return;
    const w = Number(menu.offsetWidth) || 0, h = Number(menu.offsetHeight) || 0;
    menu.style.left = `${fit((Number(r.right) || 0) - w, w, window.innerWidth)}px`;
    menu.style.top = `${fit(Number(r.bottom) || 0, h, window.innerHeight)}px`;
  };
  const openMenu = (from) => {
    if (presets.length === 0) return;
    opener = from;
    menu.replaceChildren(...presets.map(([seconds, label]) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'folder-menu-item'; b.setAttribute('role', 'menuitemradio'); b.tabIndex = -1;
      b.dataset.seconds = String(seconds); b.setAttribute('aria-checked', String(seconds === current)); b.textContent = label; return b;
    }));
    menu.hidden = false; opener.setAttribute('aria-expanded', 'true'); place();
    (items().find((b) => b.getAttribute('aria-checked') === 'true') ?? items()[0])?.focus();
  };
  button.addEventListener('click', (event) => { if (!event.isTrusted) return; if (menu.hidden) openMenu(button); else closeMenu(true); });
  // The profile row opens the menu only for the chat whose timer this script last read (the selected direct chat, settable).
  if (row) row.addEventListener('click', (event) => {
    if (!event.isTrusted) return;
    if (!menu.hidden) { closeMenu(true); return; }
    if (shownRef !== '' && shownRef === selectedRef() && !button.hidden) openMenu(row);
  });
  menu.addEventListener('keydown', (event) => {
    const list = items(), at = list.indexOf(event.target);
    const move = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: list.length - 1 }[event.key];
    if (event.key === 'Escape') { event.preventDefault(); closeMenu(true); return; }
    // Tab / Shift+Tab leave the menu: close it and let the platform move focus on (no preventDefault).
    if (event.key === 'Tab') { closeMenu(false); return; }
    if (move !== undefined && list.length > 0) { event.preventDefault(); list[(move + list.length) % list.length].focus(); }
  });
  menu.addEventListener('click', async (event) => {
    const item = event.target.closest('[data-seconds]');
    if (!event.isTrusted || item === null || item.parentNode !== menu) return;
    const ref = shownRef, seconds = Number(item.dataset.seconds);
    closeMenu(true);
    if (ref === '' || ref !== selectedRef()) return;
    menu.dataset.sends = String(++menuSends);
    const r = await bridge.invoke('chats.setTimer', { ref, seconds }).catch(() => null);
    live.textContent = r && r.done === true && typeof r.announcement === 'string' && r.announcement !== '' ? r.announcement : 'The timer could not be changed';
    void ask();
  });
  document.addEventListener('click', (event) => { if (!menu.hidden && !menu.contains(event.target) && !opener.contains(event.target)) closeMenu(false); });
  if (options && status && section) {
    /** The one Settings update path, for a click and a key alike: ONE settings.setDefaultTimer, then its own sentence. */
    const choose = async (b) => {
      const seconds = Number(b.dataset.seconds);
      section.dataset.sends = String(++defaultSends);
      const r = await bridge.invoke('settings.setDefaultTimer', { seconds }).catch(() => null);
      status.textContent = r && r.done === true && typeof r.announcement === 'string' && r.announcement !== '' ? r.announcement : 'The default timer could not be changed';
      void ask();
    };
    options.addEventListener('click', (event) => {
      const b = event.target.closest('[data-seconds]');
      if (!event.isTrusted || b === null || b.parentNode !== options) return;
      void choose(b);
    });
    // The radiogroup pattern: arrows move focus AND select (wrapping), Home / End jump; the roving tabindex follows.
    options.addEventListener('keydown', (event) => {
      const list = radios(), at = list.indexOf(event.target);
      const move = { ArrowDown: at + 1, ArrowRight: at + 1, ArrowUp: at - 1, ArrowLeft: at - 1, Home: 0, End: list.length - 1 }[event.key];
      if (!event.isTrusted || at < 0 || move === undefined) return;
      event.preventDefault();
      const to = (move + list.length) % list.length, b = list[to];
      rove(list, to); b.focus();
      if (b.getAttribute('aria-checked') === 'true') return; // Home / End onto the current default: nothing to change
      for (const o of list) o.setAttribute('aria-checked', String(o === b));
      void choose(b);
    });
  }
  rows.addEventListener('click', () => { closeMenu(false); if (timer !== null) { clearTimeout(timer); timer = null; } void ask(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && timer === null) void ask(); });
  void ask();
})();
