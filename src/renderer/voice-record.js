'use strict';
(() => {
  const get = (id) => document.getElementById(id);
  const controls = get('voice-record'), start = get('voice-record-start'), stop = get('voice-record-stop');
  const cancel = get('voice-record-cancel'), send = get('voice-record-send'), mics = get('voice-record-mics');
  const picker = get('voice-record-device'), note = get('voice-record-note'), time = get('voice-record-time');
  const rows = get('chat-rows'), block = get('block'), bridge = window.msgr;
  if (!controls || !rows || !bridge?.invoke) return;

  const active = ['requesting', 'recording', 'sending', 'unsent'];
  const labels = { requesting: 'Waiting for microphone', recording: 'Recording', sending: 'Sending voice note',
    unsent: 'Voice note not sent.', denied: 'Microphone access denied.', device: 'Microphone unavailable.',
    failed: 'Could not record voice note.', unsupported: 'Voice recording unavailable.' };
  let current = { revision: -1, state: 'idle', devices: 0, device: -1, elapsed: 0 };
  let chat = '', owner = '', starting = false, watching = false, menu = 0, alive = true;
  const invoke = (action, payload = {}) => bridge.invoke('voice.record' + action, payload).catch(() => null);
  const text = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  let refreshFailed = false;
  const closePicker = () => { menu++; picker.hidden = true; mics.setAttribute('aria-expanded', 'false'); picker.replaceChildren(); };
  const paint = () => {
    const busy = active.includes(current.state), focus = document.activeElement;
    start.hidden = busy; stop.hidden = current.state !== 'recording'; send.hidden = current.state !== 'unsent';
    cancel.hidden = !busy; mics.hidden = busy;
    if (busy && !picker.hidden) closePicker();
    time.hidden = current.state !== 'recording';
    const seconds = Math.floor(current.elapsed / 1000);
    text(time, Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0'));
    text(note, refreshFailed && !busy ? 'Could not refresh microphones. Open the microphone picker to try again.' :
      current.limit && current.state === 'sent' ? 'Voice note sent at the 10-minute limit.' : labels[current.state] ?? '');
    if (!controls.hidden && focus?.hidden && controls.contains(focus)) (stop.hidden ? send.hidden ? cancel.hidden ? start : cancel : send : stop).focus();
  };
  const apply = (view) => {
    if (!view || view.revision < current.revision) return;
    current = view;
    if (!starting && !active.includes(current.state)) owner = '';
    paint();
  };
  const watch = async () => {
    if (watching) return;
    watching = true;
    try {
      while (alive && !controls.hidden && !document.hidden && (owner || active.includes(current.state))) {
        const view = await invoke('Status', { revision: current.revision });
        if (!view || !alive) break;
        apply(view);
      }
    } finally { watching = false; }
  };
  const sync = () => {
    const selected = Array.from(rows.children).find((row) => row.getAttribute('aria-selected') === 'true');
    const next = document.body.dataset.view === 'workspace' && selected?.dataset.kind === 'direct' && block?.dataset.state !== 'blocked'
      ? selected.dataset.ref : '';
    if (next === chat) return;
    chat = next ?? ''; controls.hidden = !chat; refreshFailed = false; closePicker();
    if (owner && owner !== chat) { owner = ''; starting = false; void invoke('Cancel').then(apply); }
    if (chat) void invoke('Status', { revision: -1 }).then(apply);
  };
  start.addEventListener('voice-record-request', () => {
    if (chat && !controls.hidden && !owner) {
      owner = chat; starting = true; refreshFailed = false; closePicker(); paint();
    }
  });
  start.addEventListener('voice-record-status', async () => {
    if (!owner || owner !== chat) return;
    const snapshot = await invoke('Status', { revision: -1 });
    starting = false;
    apply(snapshot);
    void watch();
  });
  for (const [button, action] of [[stop, 'Stop'], [cancel, 'Cancel'], [send, 'Send']]) {
    button.addEventListener('click', (event) => {
      if (event.isTrusted && chat && !button.hidden) { void invoke(action).then(apply); void watch(); }
    });
  }
  mics.addEventListener('click', async (event) => {
    if (!event.isTrusted || !chat || mics.hidden) return;
    if (!picker.hidden) { closePicker(); return; }
    const request = ++menu, view = await invoke('List');
    if (request !== menu || mics.hidden) return;
    refreshFailed = !view?.refreshed;
    paint();
    if (refreshFailed) { closePicker(); mics.focus(); return; }
    const entries = view.entries;
    const option = (ref, label) => { const n = document.createElement('option'); n.value = ref; n.textContent = label; return n; };
    picker.replaceChildren(option('', 'System default'));
    entries.forEach((entry, index) => {
      if (entry?.found) picker.append(option(entry.ref, entry.label || 'Microphone ' + (index + 1)));
    });
    const selected = entries.find((entry) => entry?.selected);
    if (view.device === -2) {
      const unavailable = option('unavailable', 'Microphone unavailable'); unavailable.disabled = true; picker.append(unavailable);
    }
    picker.value = selected?.ref ?? (view.device === -2 ? 'unavailable' : '');
    picker.hidden = false; mics.setAttribute('aria-expanded', 'true'); picker.focus();
  });
  picker.addEventListener('change', (event) => { if (event.isTrusted && !picker.hidden) void invoke('Choose', { ref: picker.value }).then(apply); });
  picker.addEventListener('keydown', (event) => { if (event.isTrusted && event.key === 'Escape') { closePicker(); mics.focus(); } });
  const changes = new MutationObserver(sync);
  changes.observe(rows, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-selected', 'data-kind'] });
  changes.observe(document.body, { attributes: true, attributeFilter: ['data-view'] });
  if (block) changes.observe(block, { attributes: true, attributeFilter: ['data-state'] });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { closePicker(); return; }
    if (chat) void invoke('Status', { revision: -1 }).then(apply);
  });
  window.addEventListener('pagehide', () => { alive = false; if (owner) void invoke('Cancel'); });
  sync();
})();
