'use strict';
// MSGR-15.9-DESKTOP: the private call media host (call-media.html, its own sandboxed window and partition; call-media-electron.ts).
// ONE RTCPeerConnection per call over the main process's private port (msgr-call-media/1): iceTransportPolicy 'relay' ALWAYS
// (only the TURN servers main hands in, never a host or reflexive path), bundle + rtcp-mux, DTLS-SRTP (WebRTC cannot turn it off),
// Opus audio from getUserMedia. The local description is sent once ICE gathering completed (or
// after gatherMs), so every relay candidate travels inside the sealed offer / answer; the peer's trickled candidates arrive in
// `candidates`. Received audio feeds an AnalyserNode that is NEVER connected to a hardware output (the synthetic sink the
// launcher measures); production also plays it on the computer's speakers through one <audio> element, the launcher mutes it
// (`output` 'analyser'). Nothing is logged, stored or fetched; SDP and candidates leave only through the port.
// MSGR-15.10-DESKTOP: the devices are EXACTLY what main hands in from MSGR-15.14's CallDevices.forCall (`microphone` / `speaker`: a
// device ID, or '' for the default): the microphone is opened with {deviceId: {exact}} and its track's own deviceId verified before
// the description is sent (a different device is a failure, never a fallback), the speaker is set on the <audio> player with
// setSinkId. A video call adds ONE sendrecv video transceiver (so the offer carries m=video) and renders the peer's track in
// #remote-video; THIS call's camera is a separate getUserMedia({video: {deviceId: {exact}}, audio: false}), verified the same way
// and attached with replaceTrack, so turning it on, off or switching never renegotiates and never touches the microphone. A switch
// opens the new camera first, replaces the sender's track, and only then stops the OLD track (a failed switch keeps the old one).
// `protect` (hide / minimize / lock) stops the camera and detaches every video sink at once and is never answered; an opening that
// finishes after it is stopped. `reveal` re-attaches the REMOTE video only: a camera is never started again by itself. The self view
// (#self-view in #self-tile) is draggable by pointer and by arrow keys, clamped inside this page, which is the video area.
// MSGR-15.12-DESKTOP: SCREEN SHARE. A `share {on, source, surface}` command asks getDisplayMedia({video: true, audio: false}); main's private session
// answers it with exactly the ONE source the user chose (setDisplayMediaRequestHandler in call-media-electron.ts), so this page never holds or
// chooses a source id. The track is verified against the choice (displaySurface must be `surface`, and deviceId must be the source when Chromium
// exposes it; a mismatch is stopped and answers `unavailable`) and then REPLACES the track on the EXISTING video sender: no new peer connection, no
// addTrack / addTransceiver / createOffer, so no renegotiation and no wire change (the share rides the call's one relay-only DTLS-SRTP video
// sender). A camera that was on is stopped only after the replace succeeded (an unsolicited `camera` off). `unshare` (posted at once, never
// answered) stops the track and empties the sender; a `shareEpoch` bump makes an opening that it overtook stop its own track. The shared source
// disappearing (track `ended`) empties the sender and sends the unsolicited `share` `gone`. Hide / minimize (`protect`) keeps the share (that is
// not a lock): only the camera stops. A page going away stops every track.
// MSGR-15.17-DESKTOP: the outgoing ringback tone (the `ringback` command) is SYNTHESISED here with WebAudio (no file, no fetch, no
// new permission): a 6 s buffer, 2 s of 440 Hz + 480 Hz then 4 s of silence, looped by the source node (no timer), into a media-stream
// destination that feeds the SAME <audio> player the call's received audio uses, so it leaves through exactly the output the call
// does (and stays muted for the launcher's 'analyser' output). It stops on the `off` command, before the answer is applied
// (`accept`) and before any remote audio is attached (`sink`), and once stopped (or once remote audio exists) it never starts again.
(() => {
  const protocol = 'msgr-call-media/1', gatherMs = 10000, sinkName = 'synthetic-analyser-sink', nudge = 16;
  let port = null, pc = null, stream = null, context = null, analyser = null, player = null, output = 'speaker';
  let video = false, sender = null, camera = null, remoteTrack = null, attached = null, epoch = 0, hidden = false;
  let ring = null, ringbackOver = false, remoteAttached = false, share = null, shareEpoch = 0;
  const by = (id) => document.getElementById(id);
  const reply = (id, fields) => { if (port) port.postMessage({ v: protocol, id, ...fields }); };
  const servers = (list) => (Array.isArray(list) ? list.map((s) => ({ urls: [...s.urls], username: s.username, credential: s.credential })) : []);
  const denial = (error) => error && (error.name === 'NotAllowedError' || error.name === 'SecurityError');
  const stopTrack = (track) => { try { track.onended = null; track.stop(); } catch { /* already gone */ } };
  /** The one <audio> player of the call: ringback first, then the remote audio (MSGR-15.10: its speaker set by setSinkId in open). */
  function playerFor() {
    if (!player) { player = document.createElement('audio'); player.autoplay = true; document.body.appendChild(player); }
    player.muted = output !== 'speaker';
    return player;
  }
  /** 6 s, mono: 2 s of 440 + 480 Hz with 10 ms ramps at both edges, then 4 s of exact silence (the msgr-ios cadence). */
  function ringbackBuffer(audio) {
    const rate = audio.sampleRate, on = Math.round(rate * 2), ramp = Math.round(rate * 0.01);
    const buffer = audio.createBuffer(1, Math.round(rate * 6), rate), data = buffer.getChannelData(0);
    for (let i = 0; i < on; i++) {
      const edge = Math.min(1, i / ramp, (on - 1 - i) / ramp);
      data[i] = 0.25 * edge * (Math.sin(2 * Math.PI * 440 * i / rate) + Math.sin(2 * Math.PI * 480 * i / rate));
    }
    return buffer;
  }
  function startRingback() {
    if (!context) context = new AudioContext();
    const source = context.createBufferSource(), destination = context.createMediaStreamDestination();
    source.buffer = ringbackBuffer(context);
    source.loop = true;
    source.connect(destination);
    const p = playerFor();
    p.srcObject = destination.stream;
    source.start();
    ring = { source, destination };
    void context.resume().catch(() => undefined);
    void p.play?.()?.catch?.(() => undefined);
  }
  function stopRingback() {
    ringbackOver = true;
    const r = ring; ring = null;
    if (!r) return;
    try { r.source.stop(); } catch { /* already stopped */ }
    try { r.source.disconnect(); } catch { /* already disconnected */ }
    if (player && player.srcObject === r.destination.stream) player.srcObject = null;
  }
  function sink(remote) {
    stopRingback(); // never under the call's audio
    remoteAttached = true;
    const p = playerFor();
    p.srcObject = remote;
    void p.play?.()?.catch?.(() => undefined);
    if (!context) context = new AudioContext();
    void context.resume().catch(() => undefined);
    analyser = context.createAnalyser();
    analyser.fftSize = 4096;
    context.createMediaStreamSource(remote).connect(analyser); // never to context.destination
  }
  /** The peer's video: shown while it is live and not hidden; the "Camera off" badge says it is not (Call.dc.html:53). */
  function showRemote() {
    const element = by('remote-video'), badge = by('remote-badge');
    if (!element) return;
    const live = !!remoteTrack && !remoteTrack.muted && remoteTrack.readyState === 'live' && !hidden;
    // A new srcObject restarts the element's load, so it is replaced only when the track or `hidden` changed; a mute only moves the badge.
    const attach = remoteTrack && !hidden ? remoteTrack : null;
    if (attach !== attached) { attached = attach; element.srcObject = attach ? new MediaStream([attach]) : null; }
    if (badge) badge.hidden = live;
  }
  function onRemoteVideo(track) {
    remoteTrack = track;
    const announce = () => { showRemote(); reply(0, { kind: 'video', remote: !track.muted && track.readyState === 'live' }); };
    track.onmute = announce; track.onunmute = announce; track.onended = announce;
    announce();
  }
  async function open(message) {
    output = message.output === 'analyser' ? 'analyser' : 'speaker';
    video = message.video === true;
    const microphone = typeof message.microphone === 'string' ? message.microphone : '', speaker = typeof message.speaker === 'string' ? message.speaker : '';
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: microphone === '' ? true : { deviceId: { exact: microphone } }, video: false });
    } catch (error) {
      // A refused permission is `denied`; a chosen device that is not there is a failure (never another microphone).
      if (microphone === '' || denial(error)) return false;
      throw error;
    }
    const track = stream.getAudioTracks()[0];
    if (microphone !== '' && !(track && track.getSettings().deviceId === microphone)) { for (const t of stream.getTracks()) stopTrack(t); stream = null; throw new Error('microphone'); }
    if (track) track.onended = () => reply(0, { kind: 'state', state: 'failed' }); // the microphone was unplugged: the call fails, never another device
    if (speaker !== '') {
      const element = playerFor();
      if (typeof element.setSinkId !== 'function') throw new Error('speaker');
      await element.setSinkId(speaker);
    }
    pc = new RTCPeerConnection({ iceServers: servers(message.iceServers), iceTransportPolicy: 'relay', bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require' });
    for (const t of stream.getAudioTracks()) pc.addTrack(t, stream);
    // The offerer adds the video section; an answerer takes the transceiver the offer created (describe), because a section made
    // here by addTransceiver is NOT matched to the offered one, so its camera would never reach the peer (found by npm run call:video).
    if (video && message.command !== 'answer') sender = pc.addTransceiver('video', { direction: 'sendrecv' }).sender;
    pc.ontrack = (event) => {
      if (event.track.kind === 'video') onRemoteVideo(event.track);
      else sink(event.streams[0] ?? new MediaStream([event.track]));
    };
    pc.onconnectionstatechange = () => {
      const state = pc && pc.connectionState;
      if (state === 'connected' || state === 'disconnected' || state === 'failed') reply(0, { kind: 'state', state });
    };
    return true;
  }
  const gathered = () => new Promise((resolve) => {
    if (pc.iceGatheringState === 'complete') { resolve(); return; }
    const timer = setTimeout(resolve, gatherMs);
    pc.addEventListener('icegatheringstatechange', () => { if (pc && pc.iceGatheringState === 'complete') { clearTimeout(timer); resolve(); } });
  });
  async function describe(id, message, remote) {
    if (pc) { reply(id, { kind: 'failed' }); return; }
    if (!await open(message)) { reply(id, { kind: 'denied' }); return; }
    if (remote) {
      await pc.setRemoteDescription({ type: 'offer', sdp: remote });
      if (video) {
        const offered = pc.getTransceivers().find((t) => t.receiver.track.kind === 'video');
        if (offered) { offered.direction = 'sendrecv'; sender = offered.sender; }
      }
    }
    await pc.setLocalDescription(remote ? await pc.createAnswer() : await pc.createOffer());
    await gathered();
    reply(id, { kind: 'sdp', sdp: pc.localDescription.sdp });
  }

  // ---- THIS call's camera ----
  const selfView = () => by('self-view'), selfTile = () => by('self-tile');
  function showSelf(track) {
    const element = selfView(), tile = selfTile();
    if (element) element.srcObject = track && !hidden ? new MediaStream([track]) : null;
    if (tile) tile.hidden = !(track && !hidden);
  }
  /** The camera goes: its track stopped, the sender emptied, the self view cleared. The microphone is never touched. */
  async function cameraOff() {
    const old = camera; camera = null;
    if (old) stopTrack(old);
    if (sender && !share) { try { await sender.replaceTrack(null); } catch { /* the connection is going */ } } // a running share owns the sender (MSGR-15.12)
    showSelf(null);
  }
  async function cameraOn(id, message) {
    if (!video || !sender || share || typeof message.device !== 'string' || message.device === '') { reply(id, { kind: 'camera', state: 'unavailable' }); return; }
    const mine = epoch, device = message.device;
    let opened;
    try {
      opened = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: device } }, audio: false });
    } catch (error) { reply(id, { kind: 'camera', state: denial(error) ? 'denied' : 'unavailable' }); return; }
    const track = opened.getVideoTracks()[0];
    if (!track || mine !== epoch || track.getSettings().deviceId !== device) {
      for (const t of opened.getTracks()) stopTrack(t); // a protect arrived while it opened, or it is another device: never kept
      reply(id, { kind: 'camera', state: mine !== epoch ? 'off' : 'unavailable' });
      return;
    }
    try { await sender.replaceTrack(track); } catch { stopTrack(track); reply(id, { kind: 'camera', state: 'unavailable' }); return; } // the old camera, if any, stays
    if (mine !== epoch) { stopTrack(track); try { await sender.replaceTrack(null); } catch { /* going */ } reply(id, { kind: 'camera', state: 'off' }); return; }
    const old = camera; camera = track;
    track.onended = () => { if (camera === track) { camera = null; void sender.replaceTrack(null).catch(() => undefined); showSelf(null); reply(0, { kind: 'camera', state: 'unavailable' }); } };
    hidden = false; showRemote(); showSelf(track);
    if (old) stopTrack(old); // only now: the new camera is already sending
    reply(id, { kind: 'camera', state: 'on' });
  }
  // ---- THIS call's screen share (MSGR-15.12-DESKTOP) ----
  /** The share goes: its track stopped (stops === 1) and the sender emptied. A share opening that this overtakes stops its own track (shareEpoch). */
  function shareOff() {
    shareEpoch++;
    const old = share; share = null;
    if (!old) return;
    stopTrack(old);
    if (sender) void sender.replaceTrack(null).catch(() => undefined);
  }
  async function shareOn(id, message) {
    const surface = message.surface;
    if (!video || !sender || share || typeof message.source !== 'string' || message.source === '' || (surface !== 'monitor' && surface !== 'window')) { reply(id, { kind: 'share', state: 'unavailable' }); return; }
    const mine = shareEpoch;
    let opened;
    try {
      opened = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    } catch (error) { reply(id, { kind: 'share', state: denial(error) ? 'denied' : 'unavailable' }); return; }
    const track = opened.getVideoTracks()[0], settings = track ? track.getSettings() : {};
    // Only the chosen source: its surface must match, and its deviceId must be the chosen id when Chromium exposes one. Anything else is never kept.
    const fits = !!track && settings.displaySurface === surface && (settings.deviceId === undefined || settings.deviceId === message.source);
    if (!fits || mine !== shareEpoch) {
      for (const t of opened.getTracks()) stopTrack(t);
      reply(id, { kind: 'share', state: mine !== shareEpoch ? 'off' : 'unavailable' });
      return;
    }
    for (const t of opened.getTracks()) if (t !== track) stopTrack(t);
    try { await sender.replaceTrack(track); } catch { stopTrack(track); reply(id, { kind: 'share', state: 'unavailable' }); return; }
    if (mine !== shareEpoch) { stopTrack(track); try { await sender.replaceTrack(null); } catch { /* going */ } reply(id, { kind: 'share', state: 'off' }); return; }
    share = track;
    track.onended = () => { if (share === track) { share = null; void sender.replaceTrack(null).catch(() => undefined); reply(0, { kind: 'share', state: 'gone' }); } };
    // A camera that was on stops only now, after the share already sends; the card hears it as an unsolicited camera `off`.
    const old = camera;
    if (old) { camera = null; stopTrack(old); showSelf(null); reply(0, { kind: 'camera', state: 'off' }); }
    reply(id, { kind: 'share', state: 'on' });
  }
  /** Hide / minimize / lock: the camera stops, every video sink is emptied. No reply; the microphone and the call go on.
   *  MSGR-15.12-DESKTOP: a hide or minimize is not a lock, so a running share keeps its track on the sender (a lock stops it through `unshare`). */
  function protect() {
    epoch++; hidden = true;
    const old = camera; camera = null;
    if (old) stopTrack(old);
    if (sender && !share) void sender.replaceTrack(null).catch(() => undefined);
    showSelf(null);
    const element = by('remote-video');
    if (element) element.srcObject = null;
    attached = null; // so reveal() attaches the peer's track again
  }
  function reveal(id) { hidden = false; showRemote(); reply(id, { kind: 'done' }); }

  /** Payload-free evidence for the launcher: candidate TYPES, DTLS state, SRTP cipher, codec, packets and the sink's energy. */
  async function stats(id) {
    const report = pc ? await pc.getStats() : new Map();
    const all = [...report.values()], byId = (i) => report.get(i);
    const transport = all.find((s) => s.type === 'transport') || {};
    const pair = byId(transport.selectedCandidatePairId) || all.find((s) => s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') || {};
    const local = byId(pair.localCandidateId) || {}, remote = byId(pair.remoteCandidateId) || {};
    const inbound = all.find((s) => s.type === 'inbound-rtp' && s.kind === 'audio') || {};
    const codec = byId(inbound.codecId) || {};
    let energy = 0, peakHz = 0;
    if (analyser) {
      const wave = new Float32Array(analyser.fftSize), bins = new Float32Array(analyser.frequencyBinCount);
      analyser.getFloatTimeDomainData(wave); analyser.getFloatFrequencyData(bins);
      energy = Math.sqrt(wave.reduce((s, x) => s + x * x, 0) / wave.length);
      let best = 0; for (let i = 1; i < bins.length; i++) if (bins[i] > bins[best]) best = i;
      peakHz = Math.round(best * context.sampleRate / analyser.fftSize);
    }
    reply(id, { kind: 'stats', pair: `${local.candidateType || 'none'}-${remote.candidateType || 'none'}`, dtls: String(transport.dtlsState || 'none'),
      cipher: String(transport.srtpCipher || 'none'), codec: String(codec.mimeType || 'none'), packets: Number(inbound.packetsReceived || 0),
      energy: Number.isFinite(energy) ? energy : 0, peakHz, output: sinkName });
  }
  async function handle(message) {
    if (!message || message.v !== protocol || !Number.isSafeInteger(message.id) || message.id < 1) return;
    const id = message.id;
    try {
      if (message.command === 'protect') protect();
      else if (message.command === 'offer') await describe(id, message, null);
      else if (message.command === 'answer') await describe(id, message, String(message.sdp));
      else if (message.command === 'ringback' && typeof message.on === 'boolean') {
        if (!message.on) { stopRingback(); reply(id, { kind: 'done' }); }
        else if (remoteAttached || ringbackOver) reply(id, { kind: 'failed' }); // never over the call's audio, never again once stopped
        else { if (!ring) startRingback(); reply(id, { kind: 'done' }); }
      } else if (message.command === 'accept' && pc) { stopRingback(); await pc.setRemoteDescription({ type: 'answer', sdp: String(message.sdp) }); reply(id, { kind: 'done' }); }
      else if (message.command === 'candidates' && pc && Array.isArray(message.candidates)) {
        for (const c of message.candidates) await pc.addIceCandidate({ candidate: c.candidate, sdpMLineIndex: c.sdpMLineIndex, sdpMid: c.sdpMid }).catch(() => undefined);
        reply(id, { kind: 'done' });
      } else if (message.command === 'mute' && stream) { for (const t of stream.getAudioTracks()) t.enabled = message.on !== true; reply(id, { kind: 'done' }); }
      else if (message.command === 'camera' && pc) { if (message.on === true) await cameraOn(id, message); else { await cameraOff(); reply(id, { kind: 'camera', state: 'off' }); } }
      else if (message.command === 'share' && pc && message.on === true) await shareOn(id, message);
      else if (message.command === 'unshare') shareOff();
      else if (message.command === 'reveal' && pc) reveal(id);
      else if (message.command === 'stats') await stats(id);
      else reply(id, { kind: 'failed' });
    } catch { reply(id, { kind: 'failed' }); }
  }

  // ---- the self view: draggable by pointer and keyboard, always inside this page (= the video area) ----
  function clampSelf(tile, left, top) {
    const area = document.documentElement;
    tile.style.right = 'auto'; tile.style.bottom = 'auto';
    tile.style.left = `${Math.min(Math.max(0, left), Math.max(0, area.clientWidth - tile.offsetWidth))}px`;
    tile.style.top = `${Math.min(Math.max(0, top), Math.max(0, area.clientHeight - tile.offsetHeight))}px`;
  }
  function bindSelf() {
    const tile = selfTile();
    if (!tile) return;
    let grab = null;
    tile.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      const box = tile.getBoundingClientRect();
      grab = { id: event.pointerId, dx: event.clientX - box.left, dy: event.clientY - box.top };
      try { tile.setPointerCapture(event.pointerId); } catch { /* a synthetic pointer */ }
      event.preventDefault();
    });
    tile.addEventListener('pointermove', (event) => { if (grab && grab.id === event.pointerId) clampSelf(tile, event.clientX - grab.dx, event.clientY - grab.dy); });
    const release = (event) => { if (grab && grab.id === event.pointerId) { grab = null; try { tile.releasePointerCapture(event.pointerId); } catch { /* released */ } } };
    tile.addEventListener('pointerup', release); tile.addEventListener('pointercancel', release);
    tile.addEventListener('keydown', (event) => {
      const step = { ArrowLeft: [-nudge, 0], ArrowRight: [nudge, 0], ArrowUp: [0, -nudge], ArrowDown: [0, nudge] }[event.key];
      if (!step) return;
      const box = tile.getBoundingClientRect();
      clampSelf(tile, box.left + step[0], box.top + step[1]);
      event.preventDefault();
    });
    window.addEventListener('resize', () => { if (!tile.hidden) { const box = tile.getBoundingClientRect(); clampSelf(tile, box.left, box.top); } });
  }
  // The window is going: every track stops (the microphone too).
  window.addEventListener('pagehide', () => {
    shareEpoch++;
    for (const t of [camera, share, ...(stream ? stream.getTracks() : [])]) if (t) stopTrack(t);
    camera = null; share = null;
  });
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data !== 'msgr-call-port/1' || port || event.ports.length !== 1) return;
    port = event.ports[0];
    port.onmessage = (e) => { void handle(e.data); };
    port.start();
  });
  bindSelf();
})();
