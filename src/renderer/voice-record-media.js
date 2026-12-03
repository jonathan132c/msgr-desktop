'use strict';
(() => {
  const protocol = 'msgr-voice-record/1', sampleRate = 48000, frameSize = 1024, maxFrames = 28125;
  let port, stream, context, microphone, worklet, encoder;
  let state = 'idle', frames = 0, chunks = 0;
  let deviceCheck, checkAgain = false, checkDefaultAtStop;
  const post = (kind, extra = {}) => port.postMessage({ protocol, kind, ...extra });
  const stopTracks = () => {
    for (const track of stream?.getTracks() ?? []) track.stop();
    stream = undefined;
  };
  const release = () => {
    stopTracks();
    microphone?.disconnect(); worklet?.disconnect(); worklet?.port.close();
    if (context) void context.close().catch(() => undefined);
    if (encoder && encoder.state !== 'closed') encoder.close();
  };
  const fail = (failure) => {
    if (state === 'dead') return;
    state = 'dead'; stopTracks(); post('failure', { state: failure });
  };
  const devices = async () => (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.deviceId).slice(0, 32);
  const deviceView = (entries) => entries.map(({ deviceId, label }) => ({ id: deviceId, label: label.slice(0, 96) }));
  // enumerateDevices lists the default input first even on hosts without a "default" alias.
  const defaultInput = (entries, acquired) => {
    const alias = entries.find((device) => device.deviceId === 'default');
    const physical = entries.find((device) => device.deviceId !== 'default' && device.deviceId !== 'communications');
    if (!physical && !alias?.groupId && !alias?.label) return null;
    if (!alias && acquired && acquired !== 'default' && acquired !== physical?.deviceId) return null;
    return JSON.stringify([physical?.deviceId, alias?.groupId, alias?.label]);
  };
  const start = async (id) => {
    state = 'requesting';
    const config = { codec: 'mp4a.40.2', sampleRate, numberOfChannels: 1, bitrate: 96000, aac: { format: 'aac' } };
    if (typeof AudioEncoder !== 'function' || !(await AudioEncoder.isConfigSupported(config)).supported) { fail('unsupported'); return; }
    if (state !== 'requesting') return;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: false, audio: id ? { deviceId: { exact: id } } : true });
    } catch (error) {
      fail(error?.name === 'NotAllowedError' || error?.name === 'SecurityError' ? 'denied' : 'device'); return;
    }
    if (state !== 'requesting') { stopTracks(); return; }
    const tracks = stream.getAudioTracks(), track = tracks[0];
    if (tracks.length !== 1 || stream.getVideoTracks().length || !track || (id && track.getSettings().deviceId !== id)) { fail('device'); return; }
    track.addEventListener('ended', () => fail('device'), { once: true });
    const acquired = track.getSettings().deviceId;
    let initialDefault;
    const sameInput = (items) => {
      if (id) return items.some((device) => device.deviceId === id);
      return initialDefault !== null && defaultInput(items, acquired) === initialDefault &&
        (!acquired || acquired === 'default' || items.some((device) => device.deviceId === acquired));
    };
    navigator.mediaDevices.addEventListener('devicechange', () => {
      if (state !== 'recording') return;
      checkAgain = true;
      if (!deviceCheck) deviceCheck = (async () => {
        try {
          while (checkAgain && state !== 'dead') {
            checkAgain = false;
            const items = await devices();
            if (state === 'dead') return;
            const remains = sameInput(items);
            post('devices', { items: deviceView(items) });
            if (!remains || (state === 'recording' && track.readyState !== 'live')) fail('device');
          }
        } catch { fail('device'); }
        finally { deviceCheck = undefined; }
      })();
      return deviceCheck;
    });
    context = new AudioContext({ sampleRate, sinkId: { type: 'none' } });
    await context.audioWorklet.addModule('./voice-record-worklet.js');
    if (state !== 'requesting' || track.readyState !== 'live') { fail('device'); return; }
    microphone = context.createMediaStreamSource(stream);
    worklet = new AudioWorkletNode(context, 'voice-input', { channelCount: 1, channelCountMode: 'explicit' });
    encoder = new AudioEncoder({
      output(chunk, metadata) {
        const config = metadata?.decoderConfig;
        if (config) {
          const asc = new Uint8Array(config.description);
          if (config.codec !== 'mp4a.40.2' || config.sampleRate !== sampleRate || config.numberOfChannels !== 1 ||
              asc[0] !== 0x11 || asc[1] !== 0x88) { fail('unsupported'); return; }
        }
        if (state === 'dead' || chunks >= maxFrames) return;
        if (chunk.byteLength < 1 || chunk.byteLength > 1024) { fail('failed'); return; }
        const bytes = new Uint8Array(chunk.byteLength);
        try { chunk.copyTo(bytes); post('frame', { index: chunks++, bytes }); }
        catch { fail('failed'); } finally { bytes.fill(0); }
      },
      error: () => fail('failed'),
    });
    encoder.configure(config);
    worklet.onprocessorerror = () => fail('failed');
    worklet.port.onmessage = async ({ data }) => {
      try {
        if (data === null && state === 'finishing') {
          await encoder.flush();
          if (state !== 'finishing') return;
          state = 'dead'; release(); post('finished'); return;
        }
        if (!(data instanceof Float32Array)) { fail('failed'); return; }
        try {
          if (state !== 'recording' && state !== 'finishing') return;
          if (encoder.encodeQueueSize > 128) { fail('failed'); return; }
          const audio = new AudioData({ format: 'f32', sampleRate, numberOfFrames: frameSize, numberOfChannels: 1,
            timestamp: Math.round(frames++ * frameSize * 1000000 / sampleRate), data });
          try { encoder.encode(audio); } finally { audio.close(); }
        } finally { data.fill(0); }
      } catch { fail('failed'); }
    };
    // This output carries silence. Connecting it keeps the capture worklet scheduled in the private host.
    await context.resume();
    const items = await devices();
    initialDefault = defaultInput(items, acquired);
    if (state !== 'requesting') return;
    if (track.readyState !== 'live' || !sameInput(items)) { fail('device'); return; }
    if (!id) checkDefaultAtStop = async () => sameInput(await devices().catch(() => []));
    post('devices', { items: deviceView(items) });
    state = 'recording'; post('ready');
    microphone.connect(worklet); worklet.connect(context.destination);
  };
  window.addEventListener('message', (event) => {
    if (port || event.source !== window || event.data !== 'msgr-voice-record-port/1' || event.ports.length !== 1) return;
    port = event.ports[0];
    port.onmessage = async ({ data }) => {
      if (data?.protocol !== protocol) { fail('failed'); return; }
      try {
        if (data.kind === 'list' && data.deviceId === null && state === 'idle') {
          state = 'listing'; post('devices', { items: deviceView(await devices()) }); return;
        }
        if (data.kind === 'start' && typeof data.deviceId === 'string' && state === 'idle') { await start(data.deviceId); return; }
        if (data.kind === 'finish' && state === 'recording') {
          if (stream.getAudioTracks()[0]?.readyState !== 'live') { fail('device'); return; }
          state = 'finishing';
          const finalInput = checkDefaultAtStop?.();
          stopTracks(); microphone.disconnect();
          if (finalInput && !await finalInput) { fail('device'); return; }
          await deviceCheck;
          if (state === 'finishing') worklet.port.postMessage('finish');
          return;
        }
        fail('failed');
      } catch { fail('failed'); }
    };
  });
  window.addEventListener('pagehide', () => { state = 'dead'; release(); });
})();
