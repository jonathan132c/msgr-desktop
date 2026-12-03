'use strict';
// Voice calls (MSGR-15.9-DESKTOP). A classic deferred script wrapped so it adds no global. Its only authority is the frozen
// window.msgr.invoke bridge over the call.* channels; it has no network of its own (connect-src 'none'). The main process
// owns signaling (sealed by libsignal), TURN, the peer's identity and every state; this script renders the state and runs
// the ONE media peer the main process asks for over call.mediaTask, reporting back over call.mediaReport:
//   capture -> getUserMedia({ audio: true, video: false }) only, bounded (20 s); denied is reported, never retried silently;
//   offer / answer -> an RTCPeerConnection built ONLY from the task's relay configuration: iceTransportPolicy 'relay' and
//     exactly the TURN URIs the server returned, nothing else; the local description after gathering plus the gathered
//     candidates (the main process re-filters them to relay before anything is signaled);
//   remote -> the remote answer and remote relay candidates; stop -> every track stopped and the peer closed.
// Who: #call-start in #details offers Call for the selected DIRECT chat (#chat-rows, as block.js follows it); a TRUSTED
// click sends ONE call.place with that row's opaque ref (never an account id). The #call card shows the person the call
// is with by call.peer (asked again only when call.status's revision moves): the MSGR-15.18-DESKTOP display fallback name
// and, when one is shared, the decrypted profile picture's pixels painted into #call-avatar (initials otherwise); a
// `protected` answer drops the pixels and keeps the name. The remote track plays through the card's <audio> sink. Text is
// written with textContent; #call data-state is written last, once per answer (the test loader's signal). SDP, candidates
// and the relay credential are never written to the page or a log.
(() => {
  const by = (id) => document.getElementById(id);
  const region = by('call');
  if (!region) return;
  const status = by('call-status'), nameNode = by('call-name'), avatar = by('call-avatar');
  const accept = by('call-accept'), end = by('call-end'), close = by('call-close'), sink = by('call-audio');
  const start = by('call-start'), place = by('call-place'), rows = by('chat-rows');
  const copy = {
    idle: 'Voice calls are end-to-end encrypted and always go through the relay.',
    'requesting-mic': 'Asking for the microphone.',
    'mic-denied': 'Microphone access was denied, so nothing was sent. Allow it for this app, then call again.',
    'fetching-relay': 'Connecting to the relay.',
    'relay-unavailable': 'The call relay is unavailable, so nothing was sent. Try again later.',
    calling: 'Calling. Encrypted, relayed.', ringing: 'Incoming voice call.', connecting: 'Connecting. Encrypted, relayed.',
    'in-call': 'In call. Encrypted, relayed.', 'signaling-reconnecting': 'Reconnecting. The call continues over the relay.',
    unavailable: 'Calls are unavailable.',
  };
  const ended = { hangup: 'Call ended.', timeout: 'No answer. Call ended.', 'peer-hangup': 'The other person ended the call.',
    busy: 'The other person is on another call.', unlinked: 'Call ended: this computer was unlinked.',
    'failed-signal': 'Call ended: encrypted signaling failed.', 'failed-media': 'Call ended: the relayed connection failed.' };
  const live = new Set(['requesting-mic', 'fetching-relay', 'calling', 'ringing', 'connecting', 'in-call', 'signaling-reconnecting']);
  const startable = new Set(['idle', 'ended', 'mic-denied', 'relay-unavailable']);
  const quiet = new Set(['unlinked', 'unavailable', 'idle']);
  const write = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  const initials = (name) => name.trim().split(/\s+/u).slice(0, 2).map((word) => [...word][0] ?? '').join('').toUpperCase();

  // The selected direct chat (block.js's rule): only its opaque ref ever leaves, as call.place's one field.
  const directRef = () => {
    const row = rows ? Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true') ?? null : null;
    return row && row.dataset.kind === 'direct' && /^[0-9a-f]{32}$/.test(row.dataset.ref ?? '') ? row.dataset.ref : '';
  };

  // The person: one canvas at most, released (backing store zeroed) whenever the pixels change or are withdrawn.
  let canvas = null, peerName = '', peerRevision = -1, closedAt = '';
  const dropPixels = () => { if (canvas) { canvas.width = 0; canvas.height = 0; canvas.remove(); canvas = null; } };
  const paint = (answer) => {
    dropPixels();
    const { width, height, rgba } = answer;
    if (answer.state !== 'ready' || !Number.isInteger(width) || !Number.isInteger(height) || width < 1 || width > 160 || height < 1 || height > 160
      || typeof rgba !== 'string' || rgba.length !== Math.ceil(width * height * 4 / 3) * 4) return;
    try {
      const bytes = Uint8ClampedArray.from(atob(rgba), (c) => c.charCodeAt(0));
      if (bytes.length !== width * height * 4) return;
      const target = document.createElement('canvas');
      target.width = width; target.height = height;
      const context = target.getContext('2d');
      if (!context) return;
      const image = context.createImageData(width, height);
      image.data.set(bytes); context.putImageData(image, 0, 0);
      canvas = target; avatar.append(canvas);
    } catch { /* a refused pixel buffer leaves the initials */ }
  };
  const showPeer = (answer) => {
    if (!answer) return;
    if (answer.state === 'protected') dropPixels();
    else {
      peerName = answer.found === true ? answer.name : '';
      paint(answer);
    }
    write(nameNode, peerName);
    write(avatar, ''); // text only; the canvas (if any) is re-appended below
    if (canvas) avatar.append(canvas); else write(avatar, initials(peerName));
    region.dataset.picture = canvas ? 'ready' : 'none';
  };

  const render = (s) => {
    const state = s && typeof s.state === 'string' ? s.state : 'unavailable';
    const key = `${state}:${s?.reason ?? ''}:${s?.revision ?? ''}`;
    region.hidden = quiet.has(state) || closedAt === key;
    write(status, state === 'ended' ? ended[s.reason] ?? ended.hangup : copy[state] ?? copy.unavailable);
    accept.hidden = state !== 'ringing';
    end.hidden = !live.has(state);
    close.hidden = live.has(state);
    close.dataset.key = key;
    if (start && place) {
      const ref = directRef();
      start.hidden = ref === '' || !startable.has(state);
      place.dataset.ref = ref;
    }
    region.dataset.reason = state === 'unavailable' ? '' : String(s.reason ?? '');
    region.dataset.state = state;
  };
  const bridge = window.msgr;
  if (!bridge) { render(null); return; }
  const invoke = (channel, payload) => bridge.invoke(channel, payload);

  let peer = null, stream = null, found = [];
  const stopMedia = () => {
    if (stream) for (const track of stream.getTracks()) track.stop();
    stream = null;
    if (peer) peer.close();
    peer = null; found = [];
    sink.srcObject = null;
  };
  const report = (seq, task, fields) => invoke('call.mediaReport', { seq, task, sdp: fields.sdp ?? '', candidates: fields.candidates ?? '', state: fields.state })
    .catch(() => null);
  const build = (relay) => {
    const config = JSON.parse(relay);
    if (!config || config.iceTransportPolicy !== 'relay' || !Array.isArray(config.iceServers) || config.iceServers.length === 0 || !stream) {
      throw new Error('refused');
    }
    const iceServers = config.iceServers.map((s) => ({ urls: [...s.urls], username: String(s.username), credential: String(s.credential) }));
    peer = new RTCPeerConnection({ iceTransportPolicy: 'relay', iceServers });
    const own = peer;
    found = [];
    own.addEventListener('icecandidate', (e) => {
      if (e.candidate && e.candidate.candidate) found.push({ sdpMid: String(e.candidate.sdpMid ?? ''), sdpMLineIndex: Number(e.candidate.sdpMLineIndex ?? 0), candidate: e.candidate.candidate });
    });
    own.addEventListener('track', (e) => { if (peer === own && e.streams && e.streams[0]) sink.srcObject = e.streams[0]; });
    own.addEventListener('connectionstatechange', () => {
      if (peer === own && (own.connectionState === 'connected' || own.connectionState === 'failed')) void report(0, 'connection', { state: own.connectionState });
    });
    for (const track of stream.getAudioTracks()) own.addTrack(track, stream);
    return own;
  };
  // Waits for ICE gathering to complete, bounded: a relay that never answers still yields the description gathered so far.
  const gathered = (own) => new Promise((resolve) => {
    if (own.iceGatheringState === 'complete') { resolve(); return; }
    own.addEventListener('icegatheringstatechange', () => { if (own.iceGatheringState === 'complete') resolve(); });
    setTimeout(resolve, 5000);
  });
  const describe = async (own, seq, task) => {
    await gathered(own);
    await report(seq, task, { sdp: own.localDescription.sdp, candidates: JSON.stringify(found), state: 'ready' });
  };
  // getUserMedia bounded well inside the main process's 30 s task bound (call-media.ts taskTimeoutMs): a capture that
  // never settles is reported 'failed' (the call shows mic-denied) instead of wedging this one-task-at-a-time loop, so
  // the stop task that follows still runs. A stream that arrives after the bound is released at once, never kept.
  const captureMs = 20000;
  const capture = () => new Promise((resolve, reject) => {
    let late = false;
    const bound = setTimeout(() => { late = true; reject(new Error('capture timed out')); }, captureMs);
    navigator.mediaDevices.getUserMedia({ audio: true, video: false }).then((s) => {
      clearTimeout(bound);
      if (late) { for (const track of s.getTracks()) track.stop(); } else resolve(s);
    }, (e) => { clearTimeout(bound); reject(e); });
  });
  const run = async (t) => {
    try {
      if (t.task === 'capture') {
        let timedOut = false;
        try { stream = await capture(); } catch (e) { stream = null; timedOut = e instanceof Error && e.message === 'capture timed out'; }
        await report(t.seq, t.task, { state: stream ? 'granted' : timedOut ? 'failed' : 'denied' });
      } else if (t.task === 'offer') {
        const own = build(t.relay);
        await own.setLocalDescription(await own.createOffer());
        await describe(own, t.seq, t.task);
      } else if (t.task === 'answer') {
        const own = build(t.relay);
        await own.setRemoteDescription({ type: 'offer', sdp: t.sdp });
        await own.setLocalDescription(await own.createAnswer());
        await describe(own, t.seq, t.task);
      } else if (t.task === 'remote') {
        if (!peer) throw new Error('no peer');
        if (t.sdp !== '') await peer.setRemoteDescription({ type: 'answer', sdp: t.sdp });
        for (const c of JSON.parse(t.candidates || '[]')) await peer.addIceCandidate(c);
        await report(t.seq, t.task, { state: 'applied' });
      } else if (t.task === 'stop') {
        stopMedia();
        await report(t.seq, t.task, { state: 'stopped' });
      }
    } catch { await report(t.seq, t.task, { state: 'failed' }); }
  };

  // The main process does not push. One timer at a time, re-armed after each answer: every 250 ms while a call is live
  // (media tasks are time-critical), every two seconds otherwise. Media tasks run one at a time, in the order asked.
  let timer = null, done = 0, shown = null;
  const apply = async (s) => {
    if (s && !quiet.has(s.state) && Number.isInteger(s.revision) && s.revision !== peerRevision) {
      const answer = await invoke('call.peer', {}).catch(() => null);
      if (answer && answer.revision === s.revision) { peerRevision = s.revision; showPeer(answer); }
    }
    shown = s; render(s);
  };
  const refresh = async () => {
    await apply(await invoke('call.status', {}).catch(() => null));
    const task = await invoke('call.mediaTask', {}).catch(() => null);
    if (task && task.task !== 'none' && task.seq !== done) { done = task.seq; await run(task); }
  };
  const schedule = () => {
    if (timer !== null) return;
    const busy = shown !== null && (live.has(shown.state) || shown.state === 'mic-denied');
    timer = setTimeout(() => { timer = null; void refresh().then(schedule, schedule); }, busy ? 250 : 2000);
  };
  // Only a trusted click acts (a script-made click places, answers or ends nothing).
  const act = (event, button, channel, payload) => {
    if (event.isTrusted !== true) return;
    button.disabled = true;
    // The request resolves only when the main process has finished the step; keep polling meanwhile (media tasks).
    invoke(channel, payload).catch(() => null).then((s) => apply(s ?? shown)).finally(() => { button.disabled = false; });
    void refresh().then(schedule, schedule);
  };
  if (start && place) {
    place.addEventListener('click', (event) => { const ref = directRef(); if (ref !== '') act(event, place, 'call.place', { ref }); });
    if (rows) { rows.addEventListener('click', () => render(shown)); rows.addEventListener('keydown', () => render(shown)); }
  }
  accept.addEventListener('click', (event) => act(event, accept, 'call.accept', {}));
  end.addEventListener('click', (event) => act(event, end, 'call.end', {}));
  close.addEventListener('click', (event) => { if (event.isTrusted !== true) return; closedAt = close.dataset.key ?? ''; render(shown); });
  void refresh().then(schedule, schedule);
})();
