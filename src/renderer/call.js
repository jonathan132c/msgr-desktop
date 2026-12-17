'use strict';
// MSGR-15.9-DESKTOP: voice calls in the workspace, deferred last. The conversation header's Call control (#call-place, the
// Desktop.dc.html header's accent call button) shows for the selected DIRECT chat only (chats.js data-kind / data-ref on the
// aria-selected row); a call is placed ONLY by the preload's own trusted listener (preload.cjs: ONE call:trusted-place by that row's
// opaque ref; window.msgr.invoke refuses call.place and call.accept, which open the microphone), and this script re-reads on its
// `call-trusted` event. The call card
// (#call-panel, page level so an incoming call shows in any view) follows call.status every second while the page is visible
// (nothing asked while document.hidden; one ask on becoming visible): the peer from call.peer (the MSGR-15.18-DESKTOP display
// name, and the decrypted profile picture painted with putImageData, else the name's initials), the state line, Accept for an
// incoming call (the preload's trusted listener, ONE call:trusted-accept), the Mute microphone toggle (aria-pressed; trusted, ONE call.mute) once connecting, End (Decline while it
// rings; trusted, ONE call.end), which also dismisses an ended card. Each state line is said once in #call-live (a ringing one with the caller's name). iOS
// CallPresenter's copy where iOS has it (Call is disabled while a call is live, except an outgoing call's recoverable states: mic-denied and relay-unavailable, MSGR-11.272-DESKTOP); the rest is desktop-proposed (contracts/msgr-15-9-desktop.yaml copy). No SDP, ICE,
// aci or key ever reaches this script; nothing is stored or logged.
(() => {
  const by = (id) => document.getElementById(id);
  const place = by('call-place'), panel = by('call-panel'), rows = by('chat-rows');
  if (!place || !panel || !rows) return;
  const picture = by('call-picture'), initials = by('call-initials'), peerName = by('call-peer'), stateLine = by('call-state');
  const accept = by('call-accept'), mute = by('call-mute'), end = by('call-end'), live = by('call-live');
  const bridge = () => window.msgr;
  const copy = Object.freeze({ 'fetching-relay': 'Connecting…', 'requesting-mic': 'Connecting…', calling: 'Calling…', ringing: 'Incoming voice call',
    connecting: 'Connecting…', 'in-call': 'On call', 'signaling-reconnecting': 'Reconnecting…',
    'mic-denied': 'Microphone access is off. Allow it in your system settings, then try again.', 'relay-unavailable': 'Calls can’t connect right now. Try again.' });
  const ended = Object.freeze({ hangup: 'Call ended', 'peer-hangup': 'Call ended', timeout: 'No answer', busy: 'Busy', unlinked: 'Call ended: this computer was unlinked',
    'failed-signal': 'Couldn’t reach them. Try again.', 'failed-media': 'The call couldn’t connect securely.' });
  const active = new Set(['fetching-relay', 'requesting-mic', 'calling', 'ringing', 'connecting', 'in-call', 'signaling-reconnecting', 'mic-denied', 'relay-unavailable']);
  // MSGR-11.272-DESKTOP nit 1: mirrors call.ts (`retryable`): place() accepts these two states for an OUTGOING call (`retryable.has(state) && !incoming`).
  const retryable = new Set(['mic-denied', 'relay-unavailable']);
  let shown = { state: 'idle', reason: '', revision: -1 }, peerRevision = -1, said = '', heard = null, painted = '', asking = false, timer = null, ticks = 0;
  const write = (node, text) => { if (node && node.textContent !== text) node.textContent = text; };
  const selectedDirect = () => {
    const row = Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true');
    return row && row.dataset.kind === 'direct' && /^[0-9a-f]{32}$/.test(row.dataset.ref || '') ? row.dataset.ref : null;
  };
  const syncPlace = () => {
    const ref = selectedDirect();
    place.hidden = ref === null;
    // MSGR-11.272-DESKTOP nit 1: an outgoing call stopped at mic-denied / relay-unavailable re-enables Call, so the card's "try again"
    // copy is actionable (main's place() accepts it); an incoming one keeps Call disabled, its retry is Accept (main refuses place while incoming).
    place.disabled = active.has(shown.state) && !(retryable.has(shown.state) && shown.incoming !== true);
  };
  const initialsOf = (name) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => Array.from(w)[0].toUpperCase()).join('');
  function paintPeer(view) {
    // An unchanged answer (same found / state / revision / name) repaints nothing: no decode, no putImageData.
    const key = view ? [view.found, view.state, view.revision, view.name, view.width, view.height].join('|') : '';
    if (key !== '' && key === painted) return;
    painted = key;
    const name = view && view.found ? view.name : '';
    write(peerName, name);
    write(initials, initialsOf(name));
    const ready = view && view.found && view.state === 'ready' && view.width > 0 && view.height > 0 && typeof view.rgba === 'string';
    if (!ready) { picture.width = 0; picture.height = 0; picture.hidden = true; initials.hidden = false; return; }
    const bytes = Uint8ClampedArray.from(atob(view.rgba), (c) => c.charCodeAt(0));
    if (bytes.length !== view.width * view.height * 4) return;
    picture.width = view.width; picture.height = view.height;
    const ctx = picture.getContext('2d'), image = ctx.createImageData(view.width, view.height);
    image.data.set(bytes); bytes.fill(0);
    ctx.putImageData(image, 0, 0); image.data.fill(0);
    picture.hidden = false; initials.hidden = true;
  }
  function render(status) {
    const changed = status.state !== shown.state || status.reason !== shown.reason;
    shown = status;
    panel.dataset.state = status.state;
    panel.hidden = !(active.has(status.state) || status.state === 'ended');
    const line = status.state === 'ended' ? ended[status.reason] || 'Call ended' : copy[status.state] || '';
    write(stateLine, line);
    accept.hidden = !(status.incoming && (status.state === 'ringing' || status.state === 'mic-denied' || status.state === 'relay-unavailable'));
    mute.hidden = !(status.state === 'connecting' || status.state === 'in-call' || status.state === 'signaling-reconnecting');
    // ONE fixed name; aria-pressed alone carries the state ("Mute microphone, toggle button, pressed" reads one way only).
    mute.setAttribute('aria-pressed', String(status.muted === true));
    write(mute, 'Mute microphone');
    write(end, status.state === 'ended' ? 'Close' : status.state === 'ringing' ? 'Decline' : 'End');
    if (changed) heard = line;
    syncPlace();
  }
  // Each new state line is said once in #call-live, after the peer was asked, so a ringing call names who is calling.
  function say() {
    if (heard === null || panel.hidden) return;
    const name = peerName.textContent, text = shown.state === 'ringing' && name ? `${heard} from ${name}` : heard;
    heard = null;
    if (text !== said) { said = text; write(live, text); }
  }
  async function refresh() {
    const b = bridge();
    if (!b || asking || document.hidden) return;
    asking = true;
    try {
      const status = await b.invoke('call.status', {});
      if (status.revision !== shown.revision || status.state !== shown.state) render(status);
      // The peer is re-asked on every call change and every fifth poll (a profile name or picture that arrived meanwhile);
      // paintPeer repaints only when the answer changed.
      if (!panel.hidden && (status.revision !== peerRevision || ++ticks % 5 === 0)) {
        peerRevision = status.revision;
        paintPeer(await b.invoke('call.peer', {}));
      }
    } catch { /* the next poll asks again; nothing shown changes */ } finally { say(); asking = false; }
  }
  const schedule = () => { clearTimeout(timer); timer = setTimeout(() => { void refresh().finally(schedule); }, 1000); };
  const act = (channel, payload = {}) => async (event) => {
    if (!event.isTrusted) return;
    const b = bridge();
    if (!b) return;
    try { await b.invoke(channel, payload instanceof Function ? payload() : payload); } catch { /* refused: the poll shows what is true */ }
    shown = { ...shown, revision: -1 };
    await refresh();
  };
  // Call and Accept open the microphone: the preload's own trusted listeners send them (window.msgr.invoke refuses both) and
  // dispatch `call-trusted` once answered, so the card re-reads at once.
  const answered = () => { shown = { ...shown, revision: -1 }; void refresh(); };
  place.addEventListener('call-trusted', answered);
  accept.addEventListener('call-trusted', answered);
  mute.addEventListener('click', act('call.mute', () => ({ on: mute.getAttribute('aria-pressed') !== 'true' })));
  end.addEventListener('click', act('call.end'));
  rows.addEventListener('click', () => queueMicrotask(syncPlace));
  rows.addEventListener('keydown', () => queueMicrotask(syncPlace));
  new MutationObserver(syncPlace).observe(rows, { attributes: true, subtree: true, attributeFilter: ['aria-selected'] });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); });
  syncPlace();
  void refresh().finally(schedule);
})();
