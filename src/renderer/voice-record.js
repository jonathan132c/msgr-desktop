'use strict';
// MSGR-14.13-DESKTOP: the private sandboxed capture host. The microphone's PCM never leaves this process: it is encoded here
// to AAC-LC (WebCodecs AudioEncoder, mp4a.40.2) and only the encoded frames and the AudioSpecificConfig cross the private
// port to main, which muxes the M4A and seals it. No store, key, path, network or workspace authority; nothing is logged.
(() => {
  const protocol = 'msgr-voice-record/1', maxFrame = 8192, maxDevices = 32;
  let port = null, generation = 0, lastId = 0, pending = false, dead = false, stopping = false;
  let stream = null, reader = null, encoder = null, config = null, sampleRate = 0, channels = 0;
  const post = (message) => { if (port && !dead) port.postMessage({ v: protocol, generation, ...message }); };
  const endTracks = () => { if (stream) for (const t of stream.getTracks()) t.stop(); stream = null; };
  const dispose = () => {
    if (dead) return;
    dead = true; endTracks();
    try { void reader?.cancel(); } catch { /* already ended */ }
    reader = null;
    try { if (encoder && encoder.state !== 'closed') encoder.close(); } catch { /* already closed */ }
    encoder = null; config?.fill(0); config = null;
    // Closing the port tells main this host is gone (a fault), so a broken capture is never waited on.
    port?.close(); port = null;
  };
  const copyOf = (source) => {
    const view = ArrayBuffer.isView(source) ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength) : new Uint8Array(source);
    return Uint8Array.from(view);
  };
  const list = async () => (await navigator.mediaDevices.enumerateDevices())
    .filter((d) => d.kind === 'audioinput' && d.deviceId !== '' && d.deviceId !== 'default' && d.deviceId !== 'communications'
      && d.deviceId.length <= 256 && !/[\p{Cc}\p{Cf}]/u.test(d.deviceId))
    .slice(0, maxDevices).map((d) => ({ deviceId: d.deviceId, label: d.label.replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 256) }));
  const encode = (data) => { try { if (encoder && encoder.state === 'configured' && !stopping) encoder.encode(data); } finally { data.close(); } };
  const pump = async () => {
    try {
      while (!dead && reader && !stopping) {
        const { value, done } = await reader.read();
        if (done || dead || stopping) { value?.close(); break; }
        encode(value);
      }
    } catch { if (!stopping) dispose(); }
  };
  const output = (chunk, meta) => {
    if (dead) return;
    const description = meta?.decoderConfig?.description;
    if (description && !config) config = copyOf(description);
    const bytes = new Uint8Array(chunk.byteLength);
    chunk.copyTo(bytes);
    if (bytes.length < 1 || bytes.length > maxFrame) { bytes.fill(0); dispose(); return; }
    // Structured clone copies at postMessage; this copy is erased at once.
    post({ id: 0, state: 'frame', bytes }); bytes.fill(0);
  };
  const start = async (deviceId) => {
    const audio = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    if (deviceId !== '') audio.deviceId = { exact: deviceId };
    try { stream = await navigator.mediaDevices.getUserMedia({ audio, video: false }); } catch (error) {
      const name = error?.name;
      return name === 'NotAllowedError' || name === 'SecurityError' ? 'denied'
        : name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'NotReadableError' ? 'device' : 'failed';
    }
    if (dead) { endTracks(); return 'failed'; }
    const [track] = stream.getAudioTracks();
    // The chosen microphone or nothing: never a silent fall-back to another input.
    if (!track || (deviceId !== '' && track.getSettings().deviceId !== deviceId)) { endTracks(); return 'device'; }
    track.addEventListener('ended', () => { if (!dead && !stopping) { post({ id: 0, state: 'lost' }); dispose(); } });
    if (typeof MediaStreamTrackProcessor !== 'function' || typeof AudioEncoder !== 'function') { endTracks(); return 'failed'; }
    reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
    const first = await reader.read();
    if (first.done || dead) { first.value?.close(); endTracks(); return dead ? 'failed' : 'device'; }
    sampleRate = first.value.sampleRate; channels = first.value.numberOfChannels;
    const settings = { codec: 'mp4a.40.2', sampleRate, numberOfChannels: channels, bitrate: 64000 };
    const supported = sampleRate >= 8000 && sampleRate <= 48000 && (channels === 1 || channels === 2)
      && await AudioEncoder.isConfigSupported(settings).then((r) => r.supported === true, () => false);
    if (!supported || dead) { first.value.close(); endTracks(); return 'failed'; }
    encoder = new AudioEncoder({ output, error: () => dispose() });
    encoder.configure(settings);
    encode(first.value);
    void pump();
    return 'recording';
  };
  const stop = async (id) => {
    stopping = true; endTracks();
    try { await reader?.cancel(); } catch { /* already ended */ }
    reader = null;
    if (!encoder) throw new Error();
    await encoder.flush(); encoder.close(); encoder = null;
    if (!config || dead) throw new Error();
    const c = config; config = null;
    post({ id, state: 'stopped', config: c, sampleRate, channels }); c.fill(0);
  };
  const command = async (event) => {
    const q = event.data, object = q && typeof q === 'object' && !Array.isArray(q);
    const fields = q?.command === 'start' ? ['deviceId'] : [];
    if (!object || dead || pending || q.v !== protocol || !Number.isSafeInteger(q.id) || q.id !== lastId + 1
      || !Number.isSafeInteger(q.generation) || q.generation < 1 || (generation !== 0 && q.generation !== generation)
      || !['list', 'start', 'stop'].includes(q.command) || (q.command === 'start' && (typeof q.deviceId !== 'string' || q.deviceId.length > 256))
      || Object.keys(q).sort().join() !== ['v', 'id', 'generation', 'command', ...fields].sort().join()) { dispose(); return; }
    generation = q.generation; lastId = q.id; pending = true;
    try {
      if (q.command === 'list') post({ id: q.id, state: 'listed', devices: await list() });
      else if (q.command === 'start') { const state = await start(q.deviceId); post({ id: q.id, state, sampleRate: state === 'recording' ? sampleRate : 0 }); }
      else await stop(q.id);
    } catch { dispose(); } finally { pending = false; }
  };
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data !== 'msgr-voice-record-port/1' || event.ports.length !== 1 || port || dead) return;
    port = event.ports[0]; port.onmessage = (e) => { void command(e); }; port.onmessageerror = dispose; port.start();
  });
  window.addEventListener('pagehide', dispose);
})();
