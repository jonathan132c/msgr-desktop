'use strict';
// MSGR-15.9-DESKTOP: the private call media host (call-media.html, its own sandboxed window and partition; call-media-electron.ts).
// ONE RTCPeerConnection per call over the main process's private port (msgr-call-media/1): iceTransportPolicy 'relay' ALWAYS
// (only the TURN servers main hands in, never a host or reflexive path), bundle + rtcp-mux, DTLS-SRTP (WebRTC cannot turn it off),
// Opus audio from getUserMedia({audio: true}) only (no camera). The local description is sent once ICE gathering completed (or
// after gatherMs), so every relay candidate travels inside the sealed offer / answer; the peer's trickled candidates arrive in
// `candidates`. Received audio feeds an AnalyserNode that is NEVER connected to a hardware output (the synthetic sink the
// launcher measures); production also plays it on the computer's speakers through one <audio> element, the launcher mutes it
// (`output` 'analyser'). Nothing is logged, stored or fetched; SDP and candidates leave only through the port.
// MSGR-15.17-DESKTOP: the outgoing ringback tone (the `ringback` command) is SYNTHESISED here with WebAudio (no file, no fetch, no
// new permission): a 6 s buffer, 2 s of 440 Hz + 480 Hz then 4 s of silence, looped by the source node (no timer), into a media-stream
// destination that feeds the SAME <audio> player the call's received audio uses, so it leaves through exactly the output the call
// does (and stays muted for the launcher's 'analyser' output). It stops on the `off` command, before the answer is applied
// (`accept`) and before any remote audio is attached (`sink`), and once stopped (or once remote audio exists) it never starts again.
(() => {
  const protocol = 'msgr-call-media/1', gatherMs = 10000, sinkName = 'synthetic-analyser-sink';
  let port = null, pc = null, stream = null, context = null, analyser = null, player = null, output = 'speaker';
  let ring = null, ringbackOver = false, remoteAttached = false;
  const reply = (id, fields) => { if (port) port.postMessage({ v: protocol, id, ...fields }); };
  const servers = (list) => (Array.isArray(list) ? list.map((s) => ({ urls: [...s.urls], username: s.username, credential: s.credential })) : []);
  /** The one <audio> player of the call: ringback first, then the remote audio. */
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
  async function open(message) {
    output = message.output === 'analyser' ? 'analyser' : 'speaker';
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false }); } catch { return false; }
    pc = new RTCPeerConnection({ iceServers: servers(message.iceServers), iceTransportPolicy: 'relay', bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require' });
    for (const track of stream.getAudioTracks()) pc.addTrack(track, stream);
    pc.ontrack = (event) => sink(event.streams[0] ?? new MediaStream([event.track]));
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
    if (remote) await pc.setRemoteDescription({ type: 'offer', sdp: remote });
    await pc.setLocalDescription(remote ? await pc.createAnswer() : await pc.createOffer());
    await gathered();
    reply(id, { kind: 'sdp', sdp: pc.localDescription.sdp });
  }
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
      if (message.command === 'offer') await describe(id, message, null);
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
      else if (message.command === 'stats') await stats(id);
      else reply(id, { kind: 'failed' });
    } catch { reply(id, { kind: 'failed' }); }
  }
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data !== 'msgr-call-port/1' || port || event.ports.length !== 1) return;
    port = event.ports[0];
    port.onmessage = (e) => { void handle(e.data); };
    port.start();
  });
})();
