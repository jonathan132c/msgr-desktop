'use strict';
// All decoding/output stays in the private process; this page holds bounded state only.
(() => {
  const transcript = document.getElementById('transcript'), rows = document.getElementById('chat-rows'), bridge = window.msgr;
  if (!transcript || !rows || !bridge) return;
  const controls = new Map();
  let current = { state: 'idle', messageRef: '', position: 0, duration: 0, rate: 1, revision: -1 }, watching = false, alive = true, activeChat = '', requestedRef = '';
  const selected = () => Array.from(rows.children).find((n) => n.getAttribute('aria-selected') === 'true')?.dataset.ref ?? '';
  const clock = (ms) => { const s = Math.floor(Math.max(0, ms) / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  const write = (n, value) => { if (n.textContent !== value) n.textContent = value; };
  const errors = { transport: "Couldn't download voice note. Use Try again.", decrypt: "Couldn't decrypt voice note. Use Try again.", decode: "Couldn't decode voice note.", failed: 'Voice playback unavailable.' };
  const paint = () => {
    for (const [box, c] of controls) {
      const active = current.messageRef === c.ref, playing = active && current.state === 'playing', loading = active && current.state === 'loading';
      const label = playing ? 'Pause' : 'Play'; write(c.play, label); c.play.setAttribute('aria-label', `${label} voice note`);
      // aria-disabled, never `disabled`: disabling the focused button while it loads (or the focused select when a note
      // ends, fails or is protected) would drop keyboard focus to <body>, so the Space that should pause would reach
      // nothing. activate() and the speed listener refuse while it is set. The changing label is the only state cue.
      const busy = String(loading || box.dataset.state === 'downloading');
      if (c.play.getAttribute('aria-disabled') !== busy) c.play.setAttribute('aria-disabled', busy);
      const fixed = String(!active || !['playing', 'paused'].includes(current.state));
      if (c.speed.getAttribute('aria-disabled') !== fixed) c.speed.setAttribute('aria-disabled', fixed);
      c.speed.value = String(active ? current.rate : 1);
      const state = active ? current.state : 'idle';
      write(c.time, active && current.duration > 0 ? `${clock(current.position)} / ${clock(current.duration)}` : '');
      write(c.note, errors[state] ?? (loading ? 'Loading voice note…' : playing ? 'Playing' : state === 'paused' ? 'Paused' : ''));
      if (box.dataset.playback !== state) box.dataset.playback = state;
    }
    transcript.dataset.voiceState = current.state;
    transcript.dataset.voiceRate = String(current.rate);
  };
  const accept = (value) => {
    if (!value || !Number.isSafeInteger(value.revision) || value.revision < current.revision) return;
    current = value; paint();
  };
  const call = async (channel, payload = {}) => { const value = await bridge.invoke(channel, payload).catch(() => null); accept(value); return value; };
  // A play/status reply may still be in flight when navigation removes the controls. Own the requested target from the
  // trusted activation, so leaving its view cancels main's generation even before current.messageRef is acknowledged.
  const stop = () => { activeChat = ''; requestedRef = ''; void call('voice.stop'); };
  // At most one bounded revision wait. Lock/unlink revisions settle it immediately, independent of transcript polling.
  // MSGR-11.186-DESKTOP: paused while document.hidden (the in-flight wait settles, nothing new is asked); visibilitychange resumes it.
  const watch = async () => {
    if (watching || !alive || document.hidden || controls.size === 0) return;
    watching = true;
    try {
      while (alive && !document.hidden && controls.size > 0) {
        const value = await call('voice.status', { revision: current.revision });
        if (!value) break;
      }
    } finally { watching = false; }
  };
  const mount = (box, ref) => {
    const line = document.createElement('span'); line.className = 'msg-voice';
    const play = document.createElement('button'); play.type = 'button'; play.className = 'msg-file-action';
    const speed = document.createElement('select'); speed.className = 'msg-voice-speed'; speed.setAttribute('aria-label', 'Voice note playback speed');
    for (const rate of [1, 1.5, 2]) { const option = document.createElement('option'); option.value = String(rate); option.textContent = `${rate}×`; speed.appendChild(option); }
    const time = document.createElement('span'), note = document.createElement('span'); note.className = 'msg-voice-note'; note.setAttribute('role', 'status');
    const c = { ref, line, play, speed, time, note }; controls.set(box, c); line.append(play, speed, time, note); box.appendChild(line);
    const activate = (event) => {
      if (event.isTrusted !== true || document.hidden || selected() === '' || play.getAttribute('aria-disabled') === 'true') return;
      event.preventDefault();
      activeChat = selected(); requestedRef = ref;
      void call(current.messageRef === ref && current.state === 'playing' ? 'voice.pause' : 'voice.play',
        current.messageRef === ref && current.state === 'playing' ? { messageRef: ref } : { chatRef: selected(), messageRef: ref });
    };
    play.addEventListener('click', activate);
    // A held key's auto-repeat is default-prevented too: otherwise the browser clicks the button on every repeat.
    play.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      if (event.repeat) event.preventDefault(); else activate(event);
    });
    speed.addEventListener('change', (event) => {
      if (event.isTrusted !== true || speed.getAttribute('aria-disabled') === 'true' || document.hidden) { paint(); return; }
      void call('voice.setSpeed', { messageRef: ref, rate: Number(speed.value) });
    });
  };
  const reconcile = () => {
    const wanted = new Map();
    for (const n of Array.from(transcript.children)) {
      if (n.dataset.kind !== 'voice') continue;
      const bubble = n.className === 'msg-own' ? n : n.children[0];
      const box = Array.from(bubble?.children ?? []).find((child) => child.dataset.voice === 'true');
      if (box && box.dataset.voice === 'true') wanted.set(box, n.dataset.messageRef);
    }
    for (const [box, c] of controls) if (!wanted.has(box)) { c.line.remove(); controls.delete(box); }
    for (const [box, ref] of wanted) if (!controls.has(box)) mount(box, ref);
    const target = requestedRef || current.messageRef;
    if (target !== '' && !Array.from(controls.values()).some((c) => c.ref === target)) stop();
    paint(); void watch();
  };
  new MutationObserver(reconcile).observe(transcript, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-state', 'data-load', 'data-kept'] });
  new MutationObserver(() => {
    const target = requestedRef || current.messageRef;
    if (target !== '' && (activeChat !== selected() || !Array.from(transcript.children).some((n) => n.dataset.messageRef === target))) stop();
  }).observe(rows, { attributes: true, subtree: true, attributeFilter: ['aria-selected'] });
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); else void watch(); });
  window.addEventListener('pagehide', () => { alive = false; stop(); });
  reconcile();
})();
