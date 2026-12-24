'use strict';
// Settings > Notifications > "When the window is closed" (MSGR-16.8-DESKTOP): keep Messenger running in the tray / menu bar after its window
// closes, and open it when the user signs in to this computer. A classic deferred script wrapped so it adds no global; its ONLY authority is
// background.status / background.set over the frozen window.msgr.invoke bridge. The tray, its menu, the unread badge and the login item are
// made in the main process: this script shows and changes two booleans and has no count, name or path to read or write. Every label and the
// hint are main's closed copy (written with textContent only); the only words this script holds are the three status-line sentences below.
//   - at load, and again whenever Settings is opened, ONE background.status: `ready` enables the two role=switch rows (privacy-switch, the
//     Privacy card's vocabulary; aria-checked is main's answer) and `unavailable` disables both and says main's note. A missing bridge or a
//     refused / failed answer is `unavailable` too: it fails toward saying so, never toward a switch that does nothing.
//   - a TRUSTED click on a switch sends ONE background.set carrying BOTH booleans (the clicked one flipped, the other as main last said),
//     then reads the status again, so what shows is what main kept; the status line then says what happened (saved / unchanged / not saved /
//     the OS refused the login item), and a login item the OS refused is shown reverted.
// Named gap: the board's design has no tray, menu bar, dock badge or login-item artboard and no Settings row for them
// (design/msgr/Desktop.dc.html, DesktopSettings.dc.html): the rows reuse the Privacy card's switch vocabulary, no new visual value.
// Signal: #background-card data-state (ready | unavailable), then data-step (that state's number).
(() => {
  const by = (id) => document.getElementById(id);
  const bridge = window.msgr, card = by('background-card'), note = by('background-note');
  const rows = [{ key: 'enabled', sw: by('background-switch'), label: by('background-label'), hint: by('background-hint') },
    { key: 'openAtLogin', sw: by('background-login'), label: by('background-login-label'), hint: null }];
  if (!bridge || !card || !note || rows.some((r) => !r.sw || !r.label)) return;
  const str = (v) => (typeof v === 'string' ? v : '');
  const unavailable = note.textContent;
  const words = { saved: 'Saved.', unchanged: '', failed: 'Couldn\'t save this choice. It is unchanged.', refused: 'This computer didn\'t allow it. It is unchanged.' };
  let steps = 0, asks = 0, busy = false, last = null;
  const signal = (state) => { card.dataset.state = state; card.dataset.step = String(++steps); };
  const show = (s) => {
    const ready = s !== null && typeof s === 'object' && s.state === 'ready';
    if (!ready) {
      last = null;
      for (const r of rows) { r.sw.disabled = true; r.sw.setAttribute('aria-checked', 'false'); }
      const answered = s !== null && typeof s === 'object';
      // MSGR-11.292-DESKTOP nit 3: an answer from main (even `unavailable`) carries the closed words for both switches, so they are named
      // while disabled and OFF, exactly as in the ready branch. MSGR-11.292-DESKTOP nit 3 DECLINED for the no-answer case (no bridge answer,
      // a refused or failed invoke, the moment before the first answer): this script holds no copy of the labels (the menu bar / tray word is
      // per platform and main's alone, pinned by background-ui's 'the script holds no ...'); #notifications is hidden until Settings opens,
      // by which time the status asked at load has answered; the disabled switches sit in a role=group card whose role=status note says so.
      if (answered) { rows[0].label.textContent = str(s.label); rows[1].label.textContent = str(s.loginLabel); if (rows[0].hint) rows[0].hint.textContent = str(s.hint); }
      note.textContent = answered && str(s.note) !== '' ? str(s.note) : unavailable;
      signal('unavailable'); return;
    }
    last = s;
    rows[0].label.textContent = str(s.label); rows[1].label.textContent = str(s.loginLabel);
    if (rows[0].hint) rows[0].hint.textContent = str(s.hint);
    for (const r of rows) {
      r.sw.setAttribute('aria-checked', s[r.key] === true ? 'true' : 'false');
      r.sw.disabled = r.key === 'openAtLogin' && s.loginSupported !== true;
    }
    note.textContent = str(s.note); signal('ready');
  };
  const refresh = async () => {
    const mine = ++asks;
    const s = await bridge.invoke('background.status', {}).catch(() => null);
    if (mine === asks) show(s);
  };
  for (const row of rows) {
    row.sw.addEventListener('click', async (event) => {
      if (event.isTrusted !== true || busy || last === null || row.sw.disabled) return;
      busy = true;
      try {
        const next = { enabled: last.enabled === true, openAtLogin: last.openAtLogin === true };
        next[row.key] = !next[row.key];
        const r = await bridge.invoke('background.set', next).catch(() => null);
        await refresh();
        // What happened is said AFTER the re-read (which would clear the line): the sentence for main's state, or the failure one.
        const state = r !== null && typeof r === 'object' ? r.state : '';
        if (last !== null) note.textContent = state === 'saved' ? words.saved : state === 'unchanged' ? words.unchanged : state === 'refused' ? words.refused : words.failed;
      } finally { busy = false; }
    });
  }
  // Opening Settings asks again (another window's choice, a store that opened since the load).
  if (typeof MutationObserver === 'function') new MutationObserver(() => { if (document.body.dataset.view === 'settings' && !document.hidden) void refresh(); }).observe(document.body, { attributes: true, attributeFilter: ['data-view'] });
  void refresh();
})();
