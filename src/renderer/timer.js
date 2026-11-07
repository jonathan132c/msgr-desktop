'use strict';
// Disappearing-message timers (MSGR-14.9-DESKTOP): a classic deferred script (CSP script-src 'self') wrapped so it adds no
// global. Its only authority is window.msgr.invoke over chats.timer / chats.setTimer / settings.setDefaultTimer, naming a chat
// only by the selected #chat-rows row's opaque ref (as typing.js does); the main process re-derives the ref and accepts only
// the phone's preset seconds.
//   - The header: Desktop.dc.html's meta line under the name ("disappears after 4 weeks"; #conversation-timer-line, hidden
//     while the timer is off) and the timer button (#conversation-timer-button, shown only for a chat whose timer can be set
//     here: a direct chat). A TRUSTED click opens #timer-menu (menuitemradio per preset, the current one checked and focused;
//     ArrowUp / ArrowDown / Home / End move, Escape closes and returns focus); only a trusted choice sends ONE chats.setTimer,
//     and #timer-live (one always-present polite region) says the answer once. Named gap: no timer-picker artboard.
//   - Settings > Disappearing messages (#timers, DesktopSettings.dc.html): the default for new chats as a radiogroup of the
//     presets, shown once a default is synced (chats.timer's default-only form, ref ''); only a trusted choice sends ONE
//     settings.setDefaultTimer; #timers-status says the answer.
// Re-read on a chat switch, on becoming visible and every pollMs while visible. Text is written with textContent only.
// Signals: #conversation-timer-button data-seconds, #timers data-default, #timer-menu data-sends / #timers data-sends (requests sent).
(() => {
  const by = (id) => document.getElementById(id);
  const rows = by('chat-rows'), button = by('conversation-timer-button'), menu = by('timer-menu'), live = by('timer-live');
  const line = by('conversation-timer-line'), lineText = by('conversation-timer'), section = by('timers'), options = by('timers-options'), status = by('timers-status');
  if (!rows || !button || !menu || !live || !line || !lineText) return;
  const bridge = window.msgr;
  if (!bridge) return;
  const pollMs = 3000;
  const presets = Object.freeze([[0, 'Off'], [30, '30 seconds'], [300, '5 minutes'], [3600, '1 hour'], [28800, '8 hours'], [86400, '1 day'], [604800, '1 week'], [2419200, '4 weeks']]);
  const say = (seconds, label) => (seconds === 0 ? 'Disappearing messages turned off' : `Disappearing messages set to ${label}`);
  const labelOf = (seconds) => presets.find(([s]) => s === seconds)?.[1] ?? '';
  const selectedRef = () => Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true')?.dataset.ref ?? '';
  const write = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  let shownRef = '', current = 0, asks = 0, timer = null, menuSends = 0, defaultSends = 0;

  const paintHeader = (t) => {
    const on = t !== null && t.found === true && t.seconds > 0;
    write(lineText, on ? `disappears after ${String(t.label)}` : ''); line.hidden = !on;
    button.hidden = !(t !== null && t.found === true && t.settable === true);
    current = t !== null && t.found === true ? t.seconds : 0; button.dataset.seconds = String(current);
  };
  const paintDefault = (d) => {
    if (!section || !options) return;
    section.hidden = !(d !== null && d.settable === true);
    if (section.hidden) return;
    section.dataset.default = String(d.defaultSeconds);
    if (options.children.length !== presets.length) {
      options.replaceChildren(...presets.map(([seconds, label]) => {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'timer-option'; b.setAttribute('role', 'radio');
        b.dataset.seconds = String(seconds); b.textContent = label; return b;
      }));
    }
    for (const b of Array.from(options.children)) b.setAttribute('aria-checked', String(Number(b.dataset.seconds) === d.defaultSeconds));
  };
  const arm = () => { if (timer === null && !document.hidden) timer = setTimeout(() => { timer = null; void ask(); }, pollMs); };
  const ask = async () => {
    const ref = selectedRef(), mine = ++asks;
    const [t, d] = await Promise.all([ref === '' ? null : bridge.invoke('chats.timer', { ref }).catch(() => null), bridge.invoke('chats.timer', { ref: '' }).catch(() => null)]);
    if (mine !== asks) return;
    if (selectedRef() === ref) { shownRef = ref; paintHeader(t); }
    paintDefault(d);
    arm();
  };

  const items = () => Array.from(menu.children);
  const closeMenu = (focus) => { if (menu.hidden) return; menu.hidden = true; button.setAttribute('aria-expanded', 'false'); if (focus) button.focus(); };
  const openMenu = () => {
    menu.replaceChildren(...presets.map(([seconds, label]) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'folder-menu-item'; b.setAttribute('role', 'menuitemradio'); b.tabIndex = -1;
      b.dataset.seconds = String(seconds); b.setAttribute('aria-checked', String(seconds === current)); b.textContent = label; return b;
    }));
    menu.hidden = false; button.setAttribute('aria-expanded', 'true');
    (items().find((b) => b.getAttribute('aria-checked') === 'true') ?? items()[0])?.focus();
  };
  button.addEventListener('click', (event) => { if (!event.isTrusted) return; if (menu.hidden) openMenu(); else closeMenu(true); });
  menu.addEventListener('keydown', (event) => {
    const list = items(), at = list.indexOf(event.target);
    const move = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: list.length - 1 }[event.key];
    if (event.key === 'Escape') { event.preventDefault(); closeMenu(true); return; }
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
    live.textContent = r && r.done === true ? say(seconds, labelOf(seconds)) : 'The timer could not be changed';
    void ask();
  });
  document.addEventListener('click', (event) => { if (!menu.hidden && !menu.contains(event.target) && event.target !== button && !button.contains(event.target)) closeMenu(false); });
  if (options && status && section) {
    options.addEventListener('click', async (event) => {
      const b = event.target.closest('[data-seconds]');
      if (!event.isTrusted || b === null || b.parentNode !== options) return;
      const seconds = Number(b.dataset.seconds);
      section.dataset.sends = String(++defaultSends);
      const r = await bridge.invoke('settings.setDefaultTimer', { seconds }).catch(() => null);
      status.textContent = r && r.done === true ? `New chats: ${labelOf(seconds)}` : 'The default timer could not be changed';
      void ask();
    });
  }
  rows.addEventListener('click', () => { closeMenu(false); if (timer !== null) { clearTimeout(timer); timer = null; } void ask(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && timer === null) void ask(); });
  void ask();
})();
