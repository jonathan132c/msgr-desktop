'use strict';
// Settings > Privacy (MSGR-16.1-DESKTOP): a classic deferred script (CSP script-src 'self') wrapped so it adds no global. Its
// only authority is window.msgr.invoke over privacy.status / privacy.set; the main process accepts only the four setting names
// and their closed value lists, applies a change locally first and syncs it to this account's other devices.
//   - What shows is the EFFECTIVE state privacy.status answers (what the send paths enforce, fail closed), never a value this
//     script assumes after a click: the switches' aria-checked and the number rows' values change only from an answer, so a
//     change made on the phone shows here once it is synced. The settings (#privacy-synced) are shown once synced, the
//     #privacy-unsynced note until then; the section itself is data-settings-only (settings-nav.js) and also holds stories.js's
//     local Stories switch (MSGR-23.4-DESKTOP), which this script never touches.
//   - "How people reach you" (DesktopSettings.dc.html: label + current value): a TRUSTED activation of the row (click, Enter,
//     Space) opens its choices (role=radio buttons, the current one checked and focused; ArrowUp / ArrowDown / ArrowLeft /
//     ArrowRight / Home / End move a roving tabindex, Escape closes with focus back on the row); a trusted choice of another
//     value sends ONE privacy.set. Named gap: no chooser artboard.
//   - "Messages and this computer": Read receipts and Typing indicators as role=switch buttons; a trusted activation sends ONE
//     privacy.set with the opposite of the value shown.
//   - #privacy-live (ONE always-present polite status region) is written only when an answer's effective state differs from
//     the one shown before (a local change, a synced one), never on an unchanged re-read; a failed change says so once per
//     failure (MSGR-11.180-DESKTOP: the region is cleared first, so a second identical failure in a row is said again).
//   - MSGR-11.180-DESKTOP: a failed change is also SHOWN in #privacy-note (visible, NOT a live region: #privacy-live is visually
//     clipped), until a change succeeds, an answer changes the shown state or the settings stop being synced.
// Read once at load; re-read on opening Settings (body[data-view] becoming "settings", ui.js), on becoming visible and every
// pollMs, the last two only while Settings is the view and the page is visible (username.js's rule, MSGR-11.180-DESKTOP).
// Text is written with textContent only.
// Signals: #privacy data-state (synced | unsynced, per answer), data-reads (answers painted), data-sends (privacy.set calls).
(() => {
  const by = (id) => document.getElementById(id);
  const section = by('privacy'), live = by('privacy-live'), settingsBox = by('privacy-synced'), unsyncedNote = by('privacy-unsynced');
  const note = by('privacy-note'), body = document.body;
  if (!section || !live || !settingsBox || !unsyncedNote || !note) return;
  const bridge = window.msgr;
  if (!bridge) return;
  const pollMs = 3000;
  const settings = ['readReceipts', 'typingIndicators', 'numberVisibility', 'findByNumber'];
  const rows = {
    numberVisibility: { button: by('privacy-number'), value: by('privacy-number-value'), options: by('privacy-number-options'), label: 'Who can see my number',
      choices: [['everyone', 'Everyone'], ['myContacts', 'My contacts'], ['nobody', 'Nobody']] },
    findByNumber: { button: by('privacy-find'), value: by('privacy-find-value'), options: by('privacy-find-options'), label: 'Who can find me by number',
      choices: [['everyone', 'Everyone'], ['nobody', 'Nobody']] },
  };
  const switches = { readReceipts: { node: by('privacy-rr'), label: 'Read receipts' }, typingIndicators: { node: by('privacy-ti'), label: 'Typing indicators' } };
  if (Object.values(rows).some((r) => !r.button || !r.value || !r.options) || Object.values(switches).some((s) => !s.node)) return;
  const labelOf = (row, value) => row.choices.find(([v]) => v === value)?.[1] ?? '';
  const sentence = (k, s) => (switches[k] ? `${switches[k].label} ${s[k] ? 'on' : 'off'}` : `${rows[k].label}: ${labelOf(rows[k], s[k])}`);
  const write = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  const failed = 'That setting could not be changed';
  const clearNote = () => { if (!note.hidden) { note.hidden = true; write(note, ''); } };
  const fail = () => { write(note, failed); note.hidden = false; write(live, ''); write(live, failed); };
  let shown = null, timer = null, asks = 0, reads = 0, sends = 0;

  for (const [setting, row] of Object.entries(rows)) {
    row.options.replaceChildren(...row.choices.map(([value, label]) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'timer-option'; b.setAttribute('role', 'radio'); b.tabIndex = -1;
      b.dataset.value = value; b.dataset.setting = setting; b.setAttribute('aria-checked', 'false'); b.textContent = label; return b;
    }));
  }
  const paint = (s) => {
    const synced = s !== null && s.synced === true;
    section.dataset.state = synced ? 'synced' : 'unsynced';
    settingsBox.hidden = !synced; unsyncedNote.hidden = synced;
    if (!synced) { shown = null; clearNote(); return; }
    for (const [k, sw] of Object.entries(switches)) sw.node.setAttribute('aria-checked', String(s[k] === true));
    for (const [k, row] of Object.entries(rows)) {
      write(row.value, labelOf(row, s[k])); row.button.dataset.value = String(s[k]);
      for (const o of Array.from(row.options.children)) { const on = o.dataset.value === s[k]; o.setAttribute('aria-checked', String(on)); if (row.options.hidden) o.tabIndex = on ? 0 : -1; }
    }
    const changed = shown === null ? [] : settings.filter((k) => shown[k] !== s[k]);
    if (changed.length > 0) { clearNote(); write(live, changed.map((k) => sentence(k, s)).join('. ')); }
    shown = s;
    section.dataset.reads = String(++reads);
  };
  const polling = () => !document.hidden && body.dataset.view === 'settings';
  const stop = () => { if (timer !== null) { clearTimeout(timer); timer = null; } };
  const arm = () => { if (timer === null && polling()) timer = setTimeout(() => { timer = null; void ask(); }, pollMs); };
  const ask = async () => {
    const mine = ++asks;
    const a = await bridge.invoke('privacy.status', {}).catch(() => null);
    if (mine !== asks) return;
    // The answer names the typing switch `indicators`; everything here is keyed by the setting names privacy.set takes.
    paint(a === null ? null : { synced: a.synced, readReceipts: a.readReceipts, typingIndicators: a.indicators, numberVisibility: a.numberVisibility, findByNumber: a.findByNumber });
    arm();
  };
  const set = async (setting, value) => {
    section.dataset.sends = String(++sends);
    const r = await bridge.invoke('privacy.set', { setting, value }).catch(() => null);
    if (r && r.done === true) clearNote(); else fail();
    stop();
    await ask();
  };

  const close = (row, focus) => {
    if (row.options.hidden) return;
    row.options.hidden = true; row.button.setAttribute('aria-expanded', 'false');
    if (focus) row.button.focus();
  };
  for (const [setting, row] of Object.entries(rows)) {
    const items = () => Array.from(row.options.children);
    row.button.addEventListener('click', (event) => {
      if (!event.isTrusted) return;
      if (!row.options.hidden) { close(row, true); return; }
      for (const other of Object.values(rows)) if (other !== row) close(other, false);
      row.options.hidden = false; row.button.setAttribute('aria-expanded', 'true');
      const current = items().find((o) => o.getAttribute('aria-checked') === 'true') ?? items()[0];
      for (const o of items()) o.tabIndex = o === current ? 0 : -1;
      current?.focus();
    });
    row.options.addEventListener('keydown', (event) => {
      const list = items(), at = list.indexOf(event.target);
      if (event.key === 'Escape') { event.preventDefault(); close(row, true); return; }
      const move = { ArrowDown: at + 1, ArrowRight: at + 1, ArrowUp: at - 1, ArrowLeft: at - 1, Home: 0, End: list.length - 1 }[event.key];
      if (move === undefined || at < 0) return;
      event.preventDefault();
      const next = list[(move + list.length) % list.length];
      for (const o of list) o.tabIndex = o === next ? 0 : -1;
      next.focus();
    });
    row.options.addEventListener('click', (event) => {
      const choice = event.target.closest('[data-value]');
      if (!event.isTrusted || choice === null || choice.parentNode !== row.options) return;
      close(row, true);
      if (shown === null || choice.dataset.value === shown[setting]) return;
      void set(setting, choice.dataset.value);
    });
  }
  for (const [setting, sw] of Object.entries(switches)) {
    sw.node.addEventListener('click', (event) => {
      if (!event.isTrusted || shown === null) return;
      void set(setting, shown[setting] ? 'off' : 'on');
    });
  }
  // Outside Settings (or while hidden) nothing is asked and no poll stays armed; entering Settings re-reads at once.
  const refresh = () => { stop(); if (polling()) void ask(); };
  if (typeof MutationObserver === 'function') new MutationObserver(refresh).observe(body, { attributes: true, attributeFilter: ['data-view'] });
  by('settings-nav')?.addEventListener('click', (event) => { if (event.target.closest('[data-target]')?.dataset.target === 'privacy') refresh(); });
  document.addEventListener('visibilitychange', refresh);
  void ask();
})();
