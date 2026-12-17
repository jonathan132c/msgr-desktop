'use strict';
// MSGR-15.9-DESKTOP: the private call media host (call-media.html, its own sandboxed window and partition; call-media-electron.ts).
// ONE RTCPeerConnection per call over the main process's private port (msgr-call-media/1): iceTransportPolicy 'relay' ALWAYS
// (only the TURN servers main hands in, never a host or reflexive path), bundle + rtcp-mux, DTLS-SRTP (WebRTC cannot turn it off),
// Opus audio from getUserMedia({audio: true}) only (no camera). The local description is sent once ICE gathering completed (or
// after gatherMs), so every relay candidate travels inside the sealed offer / answer; the peer's trickled candidates arrive in
// `candidates`. Received audio feeds an AnalyserNode that is NEVER connected to a hardware output (the synthetic sink the
// launcher measures); production also plays it on the computer's speakers through one <audio> element, the launcher mutes it
// (`output` 'analyser'). Nothing is logged, stored or fetched; SDP and candidates leave only through the port.
(() => {
  const protocol = 'msgr-call-media/1', gatherMs = 10000, sinkName = 'synthetic-analyser-sink';
  let port = null, pc = null, stream = null, context = null, analyser = null, player = null, output = 'speaker';
  const reply = (id, fields) => { if (port) port.postMessage({ v: protocol, id, ...fields }); };
  const servers = (list) => (Array.isArray(list) ? list.map((s) => ({ urls: [...s.urls], username: s.username, credential: s.credential })) : []);
  function sink(remote) {
    if (!player) { player = document.createElement('audio'); player.autoplay = true; document.body.appendChild(player); }
    player.muted = output !== 'speaker';
    player.srcObject = remote;
    void player.play?.()?.catch?.(() => undefined);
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
      else if (message.command === 'accept' && pc) { await pc.setRemoteDescription({ type: 'answer', sdp: String(message.sdp) }); reply(id, { kind: 'done' }); }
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
