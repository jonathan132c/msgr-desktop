'use strict';
// MSGR-15.11-DESKTOP: the call's OWN window page. It paints the ONE main-process view of the current call (call.status, call.peer) and sends
// the user's commands; it holds no call state of its own and mirrors none (the workspace window's banner reads the same call.status). Polled
// every second while the page is visible (nothing asked while document.hidden; one ask on becoming visible), textContent only, and each new
// state line is said ONCE in #call-live. Mute microphone (ONE call.mute per activation; aria-pressed comes from the status, never the click),
// Leave (ONE call.end per activation: a live call's single sealed hangup, an ended call's dismissal, which closes this window) and Back to chat
// (call.window {action: 'chat'}: the call goes on) are ordinary bridge calls; the camera toggle, its Choose camera list and the camera
// consent are the preload's trusted listeners (call-window.cjs), whose `call-trusted` event re-reads here. Raise hand (no one-to-one wire form)
// is rendered disabled: this file attaches NO handler to it, so nothing pretends to start.
// MSGR-15.12-DESKTOP: Share screen is enabled only in a connected VIDEO call (a voice call keeps it disabled, with its reason in #call-share-note). A trusted
// press opens #call-share-sources (ONE listing in flight, aria-busy meanwhile): rows are built from call.shareSource with textContent only (an opaque ref
// and a bounded label; no source id, no thumbnail), a trusted press on a row is the preload's route that starts the share, and Escape or Cancel sends ONE
// call.shareStop and starts nothing, returning focus to the Share button. While the share runs aria-pressed comes from the STATUS (never the click), the name is
// Stop sharing, #call-sharing names the source (call.status's shareLabel) beside its Stop sharing button, the camera is disabled, and 'Sharing <label>' is said
// once in #call-live. Denied, unavailable, gone, locked and withheld each have their own closed note. The video area's rectangle is REPORTED (call.videoArea) while a video call is connected; the private media host's view is
// drawn over it by the main process. Copy: call.js's state lines and Call.dc.html's "Turn camera on"; the rest is desktop-proposed
// (contracts/msgr-15-11-desktop.yaml). No SDP, ICE, aci or key ever reaches this script; nothing is stored or logged.
(() => {
  const by = (id) => document.getElementById(id);
  const back = by('call-back'), peerName = by('call-peer'), stateLine = by('call-state'), live = by('call-live'), note = by('call-note');
  const withheld = by('call-withheld');
  const picture = by('call-picture'), initials = by('call-initials'), area = by('call-video-area');
  const mute = by('call-mute'), camera = by('call-camera'), choose = by('call-camera-choose'), cameras = by('call-cameras'), leave = by('call-leave'), leaveText = by('call-leave-text');
  const shareBtn = by('call-share'), sharePicker = by('call-share-picker'), shareList = by('call-share-sources'), shareCancel = by('call-share-cancel');
  const sharingBar = by('call-sharing'), sharingLabel = by('call-sharing-label'), shareStopBtn = by('call-share-stop'), shareNote = by('call-share-note');
  if (!back || !peerName || !leave || !mute) return;
  const bridge = () => window.msgr;
  const copy = Object.freeze({ 'fetching-relay': 'Connecting…', 'requesting-mic': 'Connecting…', calling: 'Calling…', ringing: 'Incoming voice call',
    connecting: 'Connecting…', 'in-call': 'On call', 'signaling-reconnecting': 'Reconnecting…',
    'mic-denied': 'Microphone access is off. Allow it in your system settings, then try again.', 'relay-unavailable': 'Calls can’t connect right now. Try again.',
    'mic-off': 'No microphone is chosen. Choose one in Settings > Calls, then try again.' });
  const cameraNote = Object.freeze({ denied: 'Camera access is off. Allow it in your system settings; the call goes on.', unavailable: 'Camera unavailable; the call goes on.',
    protected: 'Camera stopped while this window was hidden or locked.' });
  const ended = Object.freeze({ hangup: 'Call ended', 'peer-hangup': 'Call ended', timeout: 'No answer', busy: 'Busy', unlinked: 'Call ended: this computer was unlinked',
    'failed-signal': 'Couldn’t reach them. Try again.', 'failed-media': 'The call couldn’t connect securely.' });
  const shareCopy = Object.freeze({ denied: 'Screen recording access is off. Allow it in your system settings, then try again.', unavailable: 'There is nothing to share right now.',
    gone: 'Sharing stopped: the shared screen or window closed.', locked: 'Sharing stopped because the screen or Messenger locked.', withheld: 'Sharing is off while protected content is shown.' });
  const voiceShare = 'Screen sharing works in video calls';
  const inMedia = new Set(['connecting', 'in-call', 'signaling-reconnecting']);
  let shown = { state: 'idle', reason: '', revision: -1, video: false, camera: 'off', cameraRef: '', muted: false, share: 'off', shareLabel: '' }, peerRevision = -1, said = '', heard = null, painted = '';
  let shareOpening = 0, shareFlights = 0, shareRows = [], listNote = '';
  let asking = false, timer = null, ticks = 0, leaving = false, listed = [];
  const write = (node, text) => { if (node && node.textContent !== text) node.textContent = text; };
  const initialsOf = (name) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => Array.from(w)[0].toUpperCase()).join('');
  /** The cameras listed for THIS call: one row per listed camera, the call's own camera checked (never Settings' choice). */
  function paintCameras() {
    if (!cameras) return;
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
    let rows = [], why = cameraNote.unavailable;
    try { await b.invoke('calls.allow', { kind: 'camera' }); } catch { /* refused: nothing is listed */ }
    try {
      if (opening !== mine) return;
      const view = await b.invoke('calls.devices', { revision: -1 });
      if (view.cameraState === 'denied' || view.cameraState === 'protected') why = cameraNote[view.cameraState];
      if (view.cameraState === 'ready') {
        const answers = await Promise.all(Array.from({ length: view.cameras }, (_, index) => b.invoke('calls.device', { kind: 'camera', index }).catch(() => null)));
        rows = answers.filter((a) => a && a.found).map((a) => ({ ref: a.ref, label: a.label }));
      }
    } catch { /* nothing listed */ }
    if (opening !== mine) return; // the call left media (or the list was closed) while this listed
    opening = 0; choose.removeAttribute('aria-busy');
    // MSGR-11.282-DESKTOP nit 3: nothing listed = nothing opened. The list stays closed, focus stays on Choose camera, and the existing camera copy says why, once.
    if (rows.length === 0) { said = why; write(live, why); write(note, why); return; }
    listed = rows; paintCameras();
    cameras.hidden = false; choose.setAttribute('aria-expanded', 'true');
    [...cameras.children].find((option) => option.tabIndex === 0)?.focus();
  }
  /** MSGR-15.12-DESKTOP: the screens and windows listed for the share picker (opaque refs and bounded labels from call.shareSource, textContent only). */
  function paintShare() {
    if (!shareList) return;
    const focused = shareList.contains(document.activeElement) ? document.activeElement.dataset.ref : null;
    const current = Math.max(0, shareRows.findIndex((row) => row.ref === focused));
    const options = shareRows.map((row, index) => {
      const li = document.createElement('li');
      li.className = 'call-share-option'; li.setAttribute('role', 'option'); li.tabIndex = index === current ? 0 : -1; li.dataset.ref = row.ref; li.dataset.kind = row.kind;
      li.setAttribute('aria-selected', 'false'); li.textContent = row.label;
      return li;
    });
    shareList.textContent = '';
    for (const option of options) shareList.appendChild(option);
    if (focused !== null) options[current]?.focus();
  }
  /** Closes the picker. `cancel` sends the ONE call.shareStop that releases main's listing (Cancel, Escape, the Share button again); a chosen row or a call that left media does not. */
  function closeShare(cancel) {
    const was = shareOpening !== 0 || (sharePicker !== null && !sharePicker.hidden);
    shareOpening = 0; shareRows = [];
    if (shareBtn) { shareBtn.removeAttribute('aria-busy'); shareBtn.setAttribute('aria-expanded', 'false'); }
    if (sharePicker) sharePicker.hidden = true;
    paintShare();
    if (cancel && was) { const b = bridge(); if (b) void b.invoke('call.shareStop', {}).catch(() => undefined); }
  }
  async function openShare() {
    const b = bridge();
    if (!b || !shareBtn || !shareList || !sharePicker || shareOpening !== 0) return;
    const mine = shareOpening = ++shareFlights;
    shareBtn.setAttribute('aria-busy', 'true');
    let rows = [], why = shareCopy.unavailable;
    try {
      const view = await b.invoke('call.shareList', {});
      if (shareOpening !== mine) return;
      if (view.state === 'ready') {
        const answers = await Promise.all(Array.from({ length: view.count }, (_, index) => b.invoke('call.shareSource', { index }).catch(() => null)));
        rows = answers.filter((a) => a && a.found).map((a) => ({ ref: a.ref, kind: a.kind, label: a.label }));
      } else why = shareCopy[view.state] ?? why;
    } catch { /* nothing listed */ }
    if (shareOpening !== mine) return; // Cancel, Escape or the call leaving media closed it while this listed
    shareOpening = 0; shareBtn.removeAttribute('aria-busy');
    if (rows.length === 0) { listNote = why; said = why; write(live, why); write(shareNote, why); return; } // nothing listed = nothing opened, focus stays on Share screen
    listNote = ''; write(shareNote, '');
    shareRows = rows; paintShare();
    sharePicker.hidden = false; shareBtn.setAttribute('aria-expanded', 'true');
    [...shareList.children].find((option) => option.tabIndex === 0)?.focus();
  }
  /** ArrowUp / ArrowDown move the one Tab stop and the focus between the rows (no wrap). Space (the preload's pick) never scrolls. */
  function moveCamera(event, list = cameras) {
    if (event.key === ' ') { event.preventDefault(); return; }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const options = [...list.children], from = options.indexOf(event.target);
    if (from < 0) return;
    event.preventDefault();
    const to = Math.min(options.length - 1, Math.max(0, from + (event.key === 'ArrowDown' ? 1 : -1)));
    for (const [index, option] of options.entries()) option.tabIndex = index === to ? 0 : -1;
    options[to].focus();
  }
  // Where the video is drawn: reported only while a video call is connected and the page is visible, and only when the rectangle CHANGED
  // (an unchanged one is re-sent every `areaEvery`th poll: the backstop that lets main re-attach the view once this window may reveal media again).
  const areaEvery = 5;
  let reported = '', areaPolls = 0;
  async function reportArea(b, poll = false) {
    if (!b || !area || !shown.video || !inMedia.has(shown.state) || document.hidden) { reported = ''; return; }
    const box = area.getBoundingClientRect(), whole = (n) => Math.max(0, Math.round(n));
    if (box.width <= 0 || box.height <= 0) return;
    const rect = { x: whole(box.left), y: whole(box.top), width: whole(box.width), height: whole(box.height) }, key = `${rect.x},${rect.y},${rect.width},${rect.height}`;
    if (key === reported && !(poll && ++areaPolls >= areaEvery)) return;
    reported = key; areaPolls = 0;
    try { await b.invoke('call.videoArea', rect); } catch { reported = ''; }
  }
  function paintPeer(view) {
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
    const before = shown;
    shown = status;
    document.body.dataset.state = status.state;
    const media = status.video === true && inMedia.has(status.state);
    const base = status.state === 'ended' ? ended[status.reason] || 'Call ended' : status.state === 'ringing' && status.video ? 'Incoming video call' : copy[status.state] || '';
    write(stateLine, base);
    write(note, media && cameraNote[status.camera] ? cameraNote[status.camera] : '');
    const line = media && cameraNote[status.camera] ? `${base} · ${cameraNote[status.camera]}` : base;
    if (area && camera && choose) {
      area.hidden = !media; camera.hidden = !media; choose.hidden = !media;
      if (!media) closeCameras();
    }
    if (media && camera) {
      camera.dataset.camera = status.camera === 'on' ? 'on' : 'off';
      camera.setAttribute('aria-label', status.camera === 'on' ? 'Turn camera off' : 'Turn camera on');
      paintCameras();
    }
    // ONE fixed accessible name; aria-pressed alone carries the state, and it comes from the status.
    mute.setAttribute('aria-pressed', String(status.muted === true));
    mute.disabled = !inMedia.has(status.state);
    // MSGR-11.285-DESKTOP nit 4: Leave is the design's icon-only button (iPadCall.dc.html:67); its accessible name carries the verb, and only an ended call shows the text Close.
    const leaveName = status.state === 'ended' ? 'Close' : status.state === 'ringing' ? 'Decline' : 'Leave call';
    if (leave.getAttribute('aria-label') !== leaveName) leave.setAttribute('aria-label', leaveName);
    write(leaveText, status.state === 'ended' ? 'Close' : '');
    if (changed) heard = line;
    // MSGR-15.12-DESKTOP: the share. Enabled only in a connected video call; aria-pressed, the name, the bar and the camera all follow the STATUS.
    const sharingNow = status.video === true && status.share === 'on', canShare = media;
    if (shareBtn) {
      shareBtn.disabled = !canShare;
      shareBtn.setAttribute('aria-pressed', String(sharingNow));
      const name = sharingNow ? 'Stop sharing' : 'Share screen';
      if (shareBtn.getAttribute('aria-label') !== name) shareBtn.setAttribute('aria-label', name);
      if (!canShare || sharingNow) closeShare(false); // the call left media (it released its listing), or the share started
    }
    if (sharingBar) { sharingBar.hidden = !sharingNow; write(sharingLabel, sharingNow ? status.shareLabel : ''); }
    if (camera) camera.disabled = sharingNow; // the share owns the video sender while it runs
    if (choose) choose.disabled = sharingNow;
    const voiceCall = status.video !== true && inMedia.has(status.state);
    if (status.share !== 'off' || sharingNow) listNote = '';
    write(shareNote, voiceCall ? voiceShare : status.video === true ? shareCopy[status.share] ?? listNote : '');
    if ((before.share ?? 'off') !== status.share && status.video === true) heard = sharingNow ? `Sharing ${status.shareLabel}` : shareCopy[status.share] ?? ((before.share ?? 'off') === 'on' ? 'Stopped sharing' : heard);
  }
  function say() {
    if (heard === null) return;
    const text = heard;
    heard = null;
    if (text !== said) { said = text; write(live, text); }
  }
  async function refresh() {
    const b = bridge();
    if (!b || asking || document.hidden) return;
    asking = true;
    try {
      const status = await b.invoke('call.status', {});
      // MSGR-16.3-DESKTOP: the peer's required video is withheld (flag alone is not protection): main's closed copy in a role=status line, asked on EVERY
      // poll since a certification or a peer's requirement moves no call revision. The call and the microphone go on.
      if (withheld) { const text = typeof status.withheldNote === 'string' ? status.withheldNote : ''; write(withheld, text); withheld.hidden = text === ''; }
      if (status.revision !== shown.revision || status.state !== shown.state) render(status);
      await reportArea(b, true);
      if (status.revision !== peerRevision || ++ticks % 5 === 0) {
        peerRevision = status.revision;
        paintPeer(await b.invoke('call.peer', {}));
      }
    } catch { /* the next poll asks again; nothing shown changes */ } finally { say(); asking = false; }
  }
  const schedule = () => { clearTimeout(timer); timer = setTimeout(() => { void refresh().finally(schedule); }, 1000); };
  const act = (channel, payload = {}) => async (event) => {
    if (!event.isTrusted || (channel === 'call.end' && leaving)) return;
    const b = bridge();
    if (!b) return;
    if (channel === 'call.end') leaving = true;
    try { await b.invoke(channel, payload instanceof Function ? payload() : payload); } catch { /* refused: the poll shows what is true */ } finally { leaving = false; }
    shown = { ...shown, revision: -1 };
    await refresh();
  };
  const answered = () => { shown = { ...shown, revision: -1 }; void refresh(); };
  if (camera) camera.addEventListener('call-trusted', answered);
  if (cameras) cameras.addEventListener('call-trusted', answered);
  if (choose) choose.addEventListener('click', (event) => { if (event.isTrusted) { if (choose.getAttribute('aria-expanded') === 'true') closeCameras(); else if (opening === 0) void openCameras(); } });
  if (cameras) cameras.addEventListener('keydown', (event) => { if (event.key === 'Escape') { closeCameras(); choose.focus(); } else moveCamera(event); });
  if (shareList) {
    shareList.addEventListener('call-trusted', () => { closeShare(false); answered(); }); // the preload sent the chosen row's trusted route: the listing is spent
    shareList.addEventListener('keydown', (event) => { if (event.key === 'Escape') { closeShare(true); shareBtn.focus(); } else moveCamera(event, shareList); });
  }
  if (shareBtn) shareBtn.addEventListener('click', (event) => {
    if (!event.isTrusted || shareBtn.disabled) return;
    if (shown.share === 'on') void act('call.shareStop')(event); // Stop sharing from the control itself
    else if (shareBtn.getAttribute('aria-expanded') === 'true') { closeShare(true); shareBtn.focus(); }
    else if (shareOpening === 0) void openShare();
  });
  if (shareCancel) shareCancel.addEventListener('click', (event) => { if (event.isTrusted) { closeShare(true); shareBtn.focus(); } });
  if (shareStopBtn) shareStopBtn.addEventListener('click', act('call.shareStop'));
  back.addEventListener('click', act('call.window', { action: 'chat' }));
  mute.addEventListener('click', act('call.mute', () => ({ on: mute.getAttribute('aria-pressed') !== 'true' })));
  leave.addEventListener('click', act('call.end'));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { reported = ''; void refresh(); } });
  const relayout = () => { void reportArea(bridge()); };
  if (area && typeof ResizeObserver === 'function') new ResizeObserver(relayout).observe(area);
  if (typeof window.addEventListener === 'function') window.addEventListener('resize', relayout);
  void refresh().finally(schedule);
})();
