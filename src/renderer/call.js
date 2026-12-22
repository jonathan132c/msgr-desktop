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
// MSGR-15.10-DESKTOP: video. #call-video (Video call, beside Call) is placed by the preload's trusted listener like Call; once the
// media is connecting the card shows #call-video-area (the region the private media host's view is drawn over: this script only
// REPORTS its rectangle, call.videoArea, when it changes while a video call is visible, see reportArea), #call-camera (Turn camera on / off: the preload's
// trusted listener, THIS call's camera only) and #call-camera-choose, whose #call-cameras listbox lists the cameras for THIS call
// (calls.allow after the trusted click, then calls.devices / calls.device; the checked row is call.status's cameraRef, never
// Settings' selection; a row's trusted activation switches this call's camera and nothing else). A denied or unavailable camera is
// said beside the state line and never ends the call. Nothing is asked while document.hidden. Copy: Call.dc.html's "Turn camera on" and
// "Camera off"; the rest is desktop-proposed (contracts/msgr-15-10-desktop.yaml).
(() => {
  const by = (id) => document.getElementById(id);
  const place = by('call-place'), panel = by('call-panel'), rows = by('chat-rows');
  if (!place || !panel || !rows) return;
  const picture = by('call-picture'), initials = by('call-initials'), peerName = by('call-peer'), stateLine = by('call-state');
  const accept = by('call-accept'), mute = by('call-mute'), end = by('call-end'), live = by('call-live');
  const placeVideo = by('call-video'), area = by('call-video-area'), camera = by('call-camera'), choose = by('call-camera-choose'), cameras = by('call-cameras');
  const returnToCall = by('call-return');
  const bridge = () => window.msgr;
  const copy = Object.freeze({ 'fetching-relay': 'Connecting…', 'requesting-mic': 'Connecting…', calling: 'Calling…', ringing: 'Incoming voice call',
    connecting: 'Connecting…', 'in-call': 'On call', 'signaling-reconnecting': 'Reconnecting…',
    'mic-denied': 'Microphone access is off. Allow it in your system settings, then try again.', 'relay-unavailable': 'Calls can’t connect right now. Try again.',
    'mic-off': 'No microphone is chosen. Choose one in Settings > Calls, then try again.' });
  const cameraNote = Object.freeze({ denied: 'Camera access is off. Allow it in your system settings; the call goes on.', unavailable: 'Camera unavailable; the call goes on.',
    protected: 'Camera stopped while this window was hidden or locked.' });
  const ended = Object.freeze({ hangup: 'Call ended', 'peer-hangup': 'Call ended', timeout: 'No answer', busy: 'Busy', unlinked: 'Call ended: this computer was unlinked',
    'failed-signal': 'Couldn’t reach them. Try again.', 'failed-media': 'The call couldn’t connect securely.' });
  const active = new Set(['fetching-relay', 'requesting-mic', 'calling', 'ringing', 'connecting', 'in-call', 'signaling-reconnecting', 'mic-denied', 'mic-off', 'relay-unavailable']);
  // MSGR-11.272-DESKTOP nit 1: mirrors call.ts (`retryable`): place() accepts these states for an OUTGOING call (`retryable.has(state) && !incoming`;
  // MSGR-15.10-DESKTOP added mic-off).
  const retryable = new Set(['mic-denied', 'mic-off', 'relay-unavailable']);
  const inMedia = new Set(['connecting', 'in-call', 'signaling-reconnecting']);
  let shown = { state: 'idle', reason: '', revision: -1, video: false, camera: 'off', cameraRef: '' }, peerRevision = -1, said = '', heard = null, painted = '', asking = false, timer = null, ticks = 0;
  let listed = [];
  const write = (node, text) => { if (node && node.textContent !== text) node.textContent = text; };
  const selectedDirect = () => {
    const row = Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true');
    return row && row.dataset.kind === 'direct' && /^[0-9a-f]{32}$/.test(row.dataset.ref || '') ? row.dataset.ref : null;
  };
  const syncPlace = () => {
    const ref = selectedDirect();
    place.hidden = ref === null;
    // MSGR-11.272-DESKTOP nit 1: an outgoing call stopped at a recoverable state re-enables Call (and Video call), so the card's "try again"
    // copy is actionable (main's place() accepts it); an incoming one keeps Call disabled, its retry is Accept (main refuses place while incoming).
    place.disabled = active.has(shown.state) && !(retryable.has(shown.state) && shown.incoming !== true);
    if (placeVideo) { placeVideo.hidden = ref === null; placeVideo.disabled = place.disabled; }
  };
  /** The cameras listed for THIS call: one row per listed camera, the call's own camera checked (never Settings' choice). */
  function paintCameras() {
    if (!cameras) return;
    // The ARIA listbox model: ONE Tab stop (the focused row, else the call's own camera, else the first row); the arrow keys move it
    // (below). The poll repaints the rows, so a focused row keeps its focus across the repaint.
    const focused = cameras.contains(document.activeElement) ? document.activeElement.dataset.ref : null;
    const at = (ref) => listed.findIndex((row) => row.ref === ref);
    const current = Math.max(0, focused !== null && at(focused) >= 0 ? at(focused) : at(shown.cameraRef));
    const options = listed.map((row, index) => {
      const li = document.createElement('li');
      li.className = 'call-camera-option'; li.setAttribute('role', 'option'); li.tabIndex = index === current ? 0 : -1; li.dataset.ref = row.ref;
      li.setAttribute('aria-selected', String(row.ref === shown.cameraRef)); li.textContent = row.label;
      return li;
    });
    cameras.textContent = '';
    for (const option of options) cameras.appendChild(option);
    if (focused !== null) options[current]?.focus();
  }
  // MSGR-11.282-DESKTOP nit 4: ONE listing in flight (`opening` is its flight token, 0 = none): a second trusted click while it runs asks for no second
  // OS consent, Choose camera is aria-busy meanwhile, and closeCameras() (Escape, or render() once the call left media) cancels it, so a late answer never opens the list.
  let opening = 0, flights = 0;
  const closeCameras = () => { if (!choose || !cameras) return; opening = 0; choose.removeAttribute('aria-busy'); cameras.hidden = true; choose.setAttribute('aria-expanded', 'false'); listed = []; paintCameras(); };
  async function openCameras() {
    const b = bridge();
    if (!b || !choose || !cameras || opening !== 0) return;
    const mine = opening = ++flights;
    choose.setAttribute('aria-busy', 'true');
    let rowsOut = [], why = cameraNote.unavailable;
    try { await b.invoke('calls.allow', { kind: 'camera' }); } catch { /* refused: nothing is listed */ }
    try {
      if (opening !== mine) return;
      const view = await b.invoke('calls.devices', { revision: -1 });
      if (view.cameraState === 'denied' || view.cameraState === 'protected') why = cameraNote[view.cameraState];
      if (view.cameraState === 'ready') {
        const answers = await Promise.all(Array.from({ length: view.cameras }, (_, index) => b.invoke('calls.device', { kind: 'camera', index }).catch(() => null)));
        rowsOut = answers.filter((a) => a && a.found).map((a) => ({ ref: a.ref, label: a.label }));
      }
    } catch { /* nothing listed */ }
    if (opening !== mine) return; // the call left media (or the list was closed) while this listed
    opening = 0; choose.removeAttribute('aria-busy');
    // MSGR-11.282-DESKTOP nit 3: nothing listed = nothing opened. The list stays closed, focus stays on Choose camera, and the existing camera copy says why, once.
    if (rowsOut.length === 0) { said = why; write(live, why); return; }
    listed = rowsOut; paintCameras();
    cameras.hidden = false; choose.setAttribute('aria-expanded', 'true');
    [...cameras.children].find((option) => option.tabIndex === 0)?.focus(); // focus moves into the opened list
  }
  /** ArrowUp / ArrowDown move the one Tab stop and the focus between the rows (no wrap). Space (the preload's pick) never scrolls. */
  function moveCamera(event) {
    if (event.key === ' ') { event.preventDefault(); return; }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const options = [...cameras.children], from = options.indexOf(event.target);
    if (from < 0) return;
    event.preventDefault();
    const to = Math.min(options.length - 1, Math.max(0, from + (event.key === 'ArrowDown' ? 1 : -1)));
    for (const [index, option] of options.entries()) option.tabIndex = index === to ? 0 : -1;
    options[to].focus();
  }
  /**
   * Where the video is drawn: the card's reserved region, reported only while a video call is connected and the page is visible,
   * and only when the rectangle CHANGED (a poll, the area's ResizeObserver or a window resize notices it at once). An unchanged
   * rectangle is re-sent only every `areaEvery`th poll, the backstop that lets main re-attach the view once the window may reveal media
   * again (a lock ends with no change here); becoming visible again also re-sends it.
   */
  const areaEvery = 5;
  let reported = '', areaPolls = 0;
  async function reportArea(b, poll = false) {
    if (!b || !area || !shown.video || !inMedia.has(shown.state) || document.hidden) { reported = ''; return; }
    const box = area.getBoundingClientRect(), whole = (n) => Math.max(0, Math.round(n));
    if (box.width <= 0 || box.height <= 0) return;
    const rect = { x: whole(box.left), y: whole(box.top), width: whole(box.width), height: whole(box.height) }, key = `${rect.x},${rect.y},${rect.width},${rect.height}`;
    if (key === reported && !(poll && ++areaPolls >= areaEvery)) return;
    reported = key; areaPolls = 0;
    try { await b.invoke('call.videoArea', rect); } catch { reported = ''; /* the next poll reports again */ }
  }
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
    const changed = status.state !== shown.state || status.reason !== shown.reason || (status.video === true && status.camera !== shown.camera);
    shown = status;
    panel.dataset.state = status.state;
    panel.hidden = !(active.has(status.state) || status.state === 'ended');
    // MSGR-15.11-DESKTOP: once the call has its OWN window (call.status `window` shown | minimized) this card is only the return banner (Desktop.dc.html:65-68's
    // pinned banner vocabulary): the peer, the state line and Return to call. Mute, the camera and the video area live in that window alone, so no call state
    // is duplicated here; an incoming call still being answered keeps Accept / Decline. `window` only ever comes from main, never from a click.
    const banner = status.window === 'shown' || status.window === 'minimized';
    const answering = status.incoming === true && (status.state === 'ringing' || retryable.has(status.state));
    panel.dataset.mode = banner ? 'banner' : 'card';
    if (returnToCall) returnToCall.hidden = !banner;
    const media = !banner && status.video === true && inMedia.has(status.state);
    const base = status.state === 'ended' ? ended[status.reason] || 'Call ended' : status.state === 'ringing' && status.video ? 'Incoming video call' : copy[status.state] || '';
    const line = media && cameraNote[status.camera] ? `${base} · ${cameraNote[status.camera]}` : base;
    write(stateLine, line);
    accept.hidden = !(status.incoming && (status.state === 'ringing' || status.state === 'mic-denied' || status.state === 'mic-off' || status.state === 'relay-unavailable'));
    mute.hidden = banner || !inMedia.has(status.state);
    end.hidden = banner && !answering;
    if (area && camera && choose) { area.hidden = !media; camera.hidden = !media; choose.hidden = !media; if (!media) closeCameras(); }
    if (media && camera) { camera.dataset.camera = status.camera === 'on' ? 'on' : 'off'; write(camera, status.camera === 'on' ? 'Turn camera off' : 'Turn camera on'); paintCameras(); }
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
      await reportArea(b, true);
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
  if (placeVideo) placeVideo.addEventListener('call-trusted', answered);
  if (camera) camera.addEventListener('call-trusted', answered);
  if (cameras) cameras.addEventListener('call-trusted', answered); // a row's trusted activation switched THIS call's camera
  if (choose) choose.addEventListener('click', (event) => { if (event.isTrusted) { if (choose.getAttribute('aria-expanded') === 'true') closeCameras(); else if (opening === 0) void openCameras(); } });
  if (cameras) cameras.addEventListener('keydown', (event) => { if (event.key === 'Escape') { closeCameras(); choose.focus(); } else moveCamera(event); });
  if (returnToCall) returnToCall.addEventListener('click', act('call.window', { action: 'show' })); // an ordinary bridge call: it only shows the existing window
  mute.addEventListener('click', act('call.mute', () => ({ on: mute.getAttribute('aria-pressed') !== 'true' })));
  end.addEventListener('click', act('call.end'));
  rows.addEventListener('click', () => queueMicrotask(syncPlace));
  rows.addEventListener('keydown', () => queueMicrotask(syncPlace));
  new MutationObserver(syncPlace).observe(rows, { attributes: true, subtree: true, attributeFilter: ['aria-selected'] });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { reported = ''; void refresh(); } });
  // A card reflow or a window resize moves the area between polls: it is reported at once, not up to a poll later.
  const relayout = () => { void reportArea(bridge()); };
  if (area && typeof ResizeObserver === 'function') new ResizeObserver(relayout).observe(area);
  if (typeof window.addEventListener === 'function') window.addEventListener('resize', relayout);
  syncPlace();
  void refresh().finally(schedule);
})();
