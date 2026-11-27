'use strict';
// Voice-note recording (MSGR-14.13-DESKTOP): a classic deferred script (CSP script-src 'self') wrapped so it adds no global.
// Its only authority is window.msgr.invoke over the voice.record* channels, naming the chat only by the selected #chat-rows
// row's opaque ref and a microphone only by the per-launch ref the main process listed. No audio, device id or path is ever
// here: the microphone is opened by the main process's isolated capture host, and the note is sealed and sent there.
//   - #composer-record (a direct chat only): a TRUSTED click starts a recording (the main process asks the OS for the
//     microphone in this context; a denial leaves recording off and says so). #composer-recording (the group named "Voice message")
//     shows the elapsed m:ss beside "Recording" or "Recording · <microphone>", with Cancel (discards; Escape too) and Stop and send
//     (Send again after a failed upload). Focus moves to Stop and send when recording starts and back to the record button.
//   - #composer-mic: a TRUSTED click lists the microphones in context (voice.recordList), then opens #record-menu
//     (menuitemradio: System default + each microphone, the current one checked and focused; ArrowUp / ArrowDown / Home /
//     End move, Escape closes and returns focus, Tab closes); a trusted choice sends ONE voice.recordChoose for the next note.
//   - #record-live (one always-present polite region) says each state change once. The state is read over the bounded
//     voice.recordStatus revision wait while a recording is in progress or unsent, and once on load / becoming visible.
// Signals: #composer-recording data-state, #composer data-recording, #record-menu data-sends. Text is textContent only.
(() => {
  const by = (id) => document.getElementById(id);
  const rows = by('chat-rows'), record = by('composer-record'), mic = by('composer-mic'), chip = by('composer-recording'), composer = by('composer');
  const time = by('composer-recording-time'), text = by('composer-recording-text'), cancel = by('composer-recording-cancel'), stop = by('composer-recording-stop');
  const menu = by('record-menu'), live = by('record-live');
  if (!rows || !record || !mic || !chip || !composer || !time || !text || !cancel || !stop || !menu || !live) return;
  const bridge = window.msgr;
  if (!bridge) return;
  const call = (channel, payload = {}) => bridge.invoke(channel, payload).catch(() => null);
  const selected = () => Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true') ?? null;
  const write = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  const clock = (ms) => { const s = Math.floor(Math.max(0, Number(ms) || 0) / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  const fit = (at, size, room) => { const r = Number(room); return Number.isFinite(r) && r > 0 ? Math.max(0, Math.min(at, r - size)) : at; };
  const copy = { requesting: 'Waiting for the microphone…', recording: 'Recording', sending: 'Sending voice message…', sent: 'Voice message sent',
    unsent: 'Voice message not sent. Use Send again.', denied: 'Microphone access is off. Allow it in your system settings to record.',
    device: 'That microphone is unavailable. Choose another microphone.', failed: "Couldn't record the voice message.",
    unsupported: 'Voice messages can be sent in direct chats only.', protected: 'Recording stopped', idle: '' };
  const said = { recording: 'Recording started', sent: 'Voice message sent', protected: 'Recording stopped' };
  const busy = (s) => s === 'requesting' || s === 'recording' || s === 'sending';
  let current = null, label = '', watching = false, menuSends = 0;

  const paint = (v) => {
    if (v === null || typeof v.state !== 'string') return;
    const before = current?.state ?? '';
    current = v;
    const s = v.state, direct = selected()?.dataset.kind === 'direct';
    // Busy is aria-disabled, never `disabled`: disabling the focused button would drop keyboard focus to <body>.
    record.disabled = !direct; mic.disabled = !direct;
    record.setAttribute('aria-disabled', String(busy(s) || s === 'unsent')); mic.setAttribute('aria-disabled', String(busy(s)));
    chip.hidden = s === 'idle' || s === 'sent' || s === 'protected';
    chip.dataset.state = s; composer.dataset.recording = s;
    write(time, s === 'recording' || s === 'sending' || s === 'unsent' ? clock(v.elapsed) : '');
    write(text, s === 'recording' && label !== '' ? `${copy.recording} · ${label}` : (copy[s] ?? ''));
    stop.hidden = !(s === 'recording' || s === 'unsent');
    write(stop, s === 'unsent' ? 'Send again' : 'Stop and send');
    cancel.hidden = s === 'sending';
    write(cancel, s === 'recording' || s === 'requesting' || s === 'unsent' ? 'Cancel' : 'Dismiss');
    // A chip control that just hid (Stop and send / Send again / Cancel while sending) hands its focus to the record button,
    // before the browser drops it to <body>.
    const held = document.activeElement;
    const lost = (held === stop && stop.hidden) || (held === cancel && cancel.hidden) || (chip.hidden && chip.contains(held));
    if (lost && !record.disabled) record.focus();
    if (s !== before) {
      const line = v.limit === true && s === 'sent' ? 'Voice message reached 10 minutes and was sent' : (said[s] ?? copy[s] ?? '');
      if (line !== '') write(live, line);
      if (s === 'recording' && !stop.hidden) stop.focus();
      else if (busy(before) && !busy(s) && chip.contains(document.activeElement) && !record.disabled) record.focus();
    }
  };
  /** Follows the recorder while something is in progress (the main side wakes it on every change, else after 1 s). */
  const watch = async () => {
    if (watching) return;
    watching = true;
    try {
      while (!document.hidden) {
        const v = await call('voice.recordStatus', { revision: current?.revision ?? -1 });
        if (v === null) break;
        paint(v);
        if (!busy(v.state) && v.state !== 'unsent') break;
      }
    } finally { watching = false; }
  };
  const act = async (channel, payload) => { paint(await call(channel, payload)); void watch(); };

  record.addEventListener('click', (event) => {
    const row = selected();
    if (!event.isTrusted || record.disabled || record.getAttribute('aria-disabled') === 'true' || row === null || row.dataset.kind !== 'direct') return;
    void act('voice.recordStart', { chatRef: row.dataset.ref });
  });
  stop.addEventListener('click', (event) => {
    if (!event.isTrusted || current === null) return;
    if (current.state === 'recording') void act('voice.recordStop', {});
    else if (current.state === 'unsent') void act('voice.recordSend', {});
  });
  cancel.addEventListener('click', async (event) => {
    if (!event.isTrusted) return;
    const wasRecording = current?.state === 'recording';
    await act('voice.recordCancel', {});
    if (wasRecording) write(live, 'Recording cancelled');
    if (!record.disabled) record.focus();
  });
  chip.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !cancel.hidden) { event.preventDefault(); cancel.click(); } });

  const items = () => Array.from(menu.children);
  const closeMenu = (focus) => { if (menu.hidden) return; menu.hidden = true; mic.setAttribute('aria-expanded', 'false'); if (focus) mic.focus(); };
  /** Above the trigger (the composer is the window's bottom row), end-aligned, kept inside the window. */
  const place = () => {
    const r = mic.getBoundingClientRect?.();
    if (!r || !menu.style) return;
    const w = Number(menu.offsetWidth) || 0, h = Number(menu.offsetHeight) || 0;
    menu.style.left = `${fit((Number(r.right) || 0) - w, w, window.innerWidth)}px`;
    menu.style.top = `${fit((Number(r.top) || 0) - h, h, window.innerHeight)}px`;
  };
  const item = (ref, name, checked) => {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'folder-menu-item'; b.setAttribute('role', 'menuitemradio'); b.tabIndex = -1;
    b.dataset.ref = ref; b.setAttribute('aria-checked', String(checked)); b.textContent = name; return b;
  };
  const openMenu = async () => {
    const v = await call('voice.recordList', {});
    if (v === null) { write(live, "Couldn't list the microphones"); return; }
    paint(v);
    const rows = await Promise.all(Array.from({ length: v.devices }, (_, index) => call('voice.recordDevice', { index })));
    const found = rows.filter((d) => d?.found === true);
    menu.replaceChildren(item('', 'System default', !found.some((d) => d.selected)), ...found.map((d) => item(d.ref, d.label, d.selected === true)));
    menu.hidden = false; mic.setAttribute('aria-expanded', 'true'); place();
    (items().find((b) => b.getAttribute('aria-checked') === 'true') ?? items()[0])?.focus();
  };
  mic.addEventListener('click', (event) => {
    if (!event.isTrusted || mic.disabled || mic.getAttribute('aria-disabled') === 'true') return;
    if (menu.hidden) void openMenu(); else closeMenu(true);
  });
  menu.addEventListener('keydown', (event) => {
    const list = items(), at = list.indexOf(event.target);
    const move = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: list.length - 1 }[event.key];
    if (event.key === 'Escape') { event.preventDefault(); closeMenu(true); return; }
    if (event.key === 'Tab') { closeMenu(false); return; }
    if (move !== undefined && list.length > 0) { event.preventDefault(); list[(move + list.length) % list.length].focus(); }
  });
  menu.addEventListener('click', async (event) => {
    const choice = event.target.closest('[data-ref]');
    if (!event.isTrusted || choice === null || choice.parentNode !== menu) return;
    const name = choice.textContent;
    closeMenu(true);
    menu.dataset.sends = String(++menuSends);
    const v = await call('voice.recordChoose', { ref: choice.dataset.ref });
    if (v === null) { write(live, "Couldn't change the microphone"); return; }
    label = choice.dataset.ref === '' ? '' : name;
    paint(v); write(live, `Microphone: ${name}`);
  });
  document.addEventListener('click', (event) => { if (!menu.hidden && !menu.contains(event.target) && event.target !== mic && !mic.contains(event.target)) closeMenu(false); });
  // A chat switch re-decides whether recording is offered (direct chats only); a recording keeps its own chat.
  rows.addEventListener('click', () => { closeMenu(false); if (current !== null) paint(current); else void watch(); });
  new MutationObserver(() => { if (current !== null) paint(current); }).observe(rows, { attributes: true, attributeFilter: ['aria-selected'], subtree: true });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void watch(); });
  void watch();
})();
