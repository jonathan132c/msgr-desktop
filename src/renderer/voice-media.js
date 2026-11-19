'use strict';
// Private sandboxed media host. AAC/M4A decoding and PCM never enter the conversation renderer or a media URL.
(() => {
  const protocol = 'msgr-voice-media/1', maxBytes = 16 * 1048576, maxSeconds = 600, maxPcmBytes = 128 * 1048576;
  let port = null, context = null, pcm = null, source = null, generation = 0, lastId = 0, pending = false, dead = false;
  let offset = 0, started = 0, rate = 1;
  // Bound the AAC sample table BEFORE Chromium allocates decoded output. One unfragmented audio track only;
  // phone M4A uses mp4a, mdhd and stts/stsz. Unsupported containers fail closed rather than guessing a decoder.
  const boundedM4a = (bytes) => {
    const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let boxes = 0, tracks = 0, scale = 0, duration = 0, samples = 0, timed = 0, sampleRate = 0, channels = 0;
    const u32 = (at) => data.getUint32(at), text = (at) => String.fromCharCode(...bytes.subarray(at, at + 4));
    const scan = (begin, end, depth) => {
      if (depth > 8) throw new Error();
      for (let at = begin; at < end;) {
        if (++boxes > 65536 || at + 8 > end) throw new Error();
        const size = u32(at), kind = text(at + 4), body = at + 8, limit = at + size;
        if (size < 8 || limit > end) throw new Error();
        if (kind === 'trak' && ++tracks > 1) throw new Error();
        if (['moov', 'trak', 'mdia', 'minf', 'stbl'].includes(kind)) scan(body, limit, depth + 1);
        else if (kind === 'mdhd') {
          if (body + 20 > limit || bytes[body] !== 0 || scale !== 0) throw new Error();
          scale = u32(body + 12); duration = u32(body + 16);
          if (scale < 8000 || scale > 48000 || duration < 1 || duration > maxSeconds * scale) throw new Error();
        } else if (kind === 'stsd') {
          if (sampleRate !== 0 || body + 44 > limit || u32(body + 4) !== 1 || text(body + 12) !== 'mp4a') throw new Error();
          const entry = body + 8; channels = data.getUint16(entry + 24); sampleRate = u32(entry + 32) / 65536;
          if (data.getUint16(entry + 16) !== 0 || channels < 1 || channels > 2 || sampleRate < 8000 || sampleRate > 48000) throw new Error();
        } else if (kind === 'stsz') {
          if (body + 12 > limit || samples !== 0) throw new Error();
          const fixed = u32(body + 4); samples = u32(body + 8);
          if (samples < 1 || samples > 28125 || fixed > 8192 || (!fixed && body + 12 + samples * 4 !== limit)) throw new Error();
          if (!fixed) for (let i = 0; i < samples; i++) { const n = u32(body + 12 + i * 4); if (n < 1 || n > 8192) throw new Error(); }
        } else if (kind === 'stts') {
          if (body + 8 > limit || timed !== 0) throw new Error();
          const entries = u32(body + 4); if (entries < 1 || entries > 28125 || body + 8 + entries * 8 !== limit) throw new Error();
          for (let i = 0; i < entries; i++) {
            const n = u32(body + 8 + i * 8), delta = u32(body + 12 + i * 8);
            if (n < 1 || delta < 1 || delta > 1024) throw new Error(); timed += n;
            if (timed > 28125) throw new Error();
          }
        } else if (['moof', 'cmov', 'sinf', 'encv', 'enca'].includes(kind)) throw new Error();
        at = limit;
      }
    };
    scan(0, bytes.length, 0);
    if (tracks !== 1 || !sampleRate || !scale || !samples || samples !== timed) throw new Error();
    // mdhd's timescale need not equal the audio rate. Bound both declarations: using only the timescale lets a
    // low-rate track claim a short timeline while requesting minutes more decoded audio. Web Audio resamples to 48 kHz.
    const seconds = Math.max(duration / scale, samples * 1024 / Math.min(scale, sampleRate));
    if (seconds > maxSeconds + 1 || Math.ceil(seconds * 48000) * channels * 4 > maxPcmBytes) throw new Error();
  };
  const position = () => pcm ? Math.min(pcm.duration, offset + (source ? (context.currentTime - started) * rate : 0)) : 0;
  const detach = () => { if (source) { source.onended = null; source.stop(); source.disconnect(); source = null; } };
  const dispose = () => {
    dead = true; detach();
    if (pcm) { for (let c = 0; c < pcm.numberOfChannels; c++) pcm.getChannelData(c).fill(0); pcm = null; }
    if (context) { void context.close(); context = null; }
    port?.close(); port = null;
  };
  const reply = (id, state) => port?.postMessage({ v: protocol, id, generation, state,
    position: state === 'decode' || state === 'failed' ? 0 : position() * 1000,
    duration: state === 'decode' || state === 'failed' ? 0 : (pcm?.duration ?? 0) * 1000 });
  const start = async () => {
    await context.resume();
    if (dead) return;
    const node = context.createBufferSource(); node.buffer = pcm; node.playbackRate.value = rate; node.connect(context.destination);
    source = node; started = context.currentTime;
    node.onended = () => { if (source !== node || dead) return; source = null; node.disconnect(); offset = pcm.duration; reply(0, 'ended'); dispose(); };
    node.start(0, offset);
  };
  const command = async (event) => {
    const q = event.data, object = q && typeof q === 'object' && !Array.isArray(q);
    const fields = q?.command === 'load' ? ['bytes'] : q?.command === 'play' ? ['position', 'rate'] : q?.command === 'speed' ? ['rate'] : [];
    if (!object || dead || pending || q.v !== protocol || !Number.isSafeInteger(q.id) || q.id !== lastId + 1
      || !Number.isSafeInteger(q.generation) || q.generation < 1 || (generation !== 0 && q.generation !== generation)
      || !['load', 'play', 'pause', 'speed'].includes(q.command)
      || Object.keys(q).sort().join() !== ['v', 'id', 'generation', 'command', ...fields].sort().join()) { dispose(); return; }
    generation = q.generation; lastId = q.id; pending = true;
    let bytes = null;
    try {
      if (q.command === 'load') {
        if (pcm || context || !(q.bytes instanceof Uint8Array) || q.bytes.length < 12 || q.bytes.length > maxBytes) throw new Error();
        bytes = q.bytes;
        // Require an ISO base-media file. The actual codec is decided by Chromium's AAC decoder, never trusted metadata.
        if (String.fromCharCode(...bytes.subarray(4, 8)) !== 'ftyp') throw new Error();
        boundedM4a(bytes);
        context = new AudioContext({ sampleRate: 48000 });
        const compressed = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        bytes.fill(0); bytes = null;
        const decoded = await context.decodeAudioData(compressed);
        if (dead) { for (let c = 0; c < decoded.numberOfChannels; c++) decoded.getChannelData(c).fill(0); return; }
        pcm = decoded;
        if (!Number.isFinite(pcm.duration) || pcm.duration <= 0 || pcm.duration > maxSeconds || pcm.numberOfChannels < 1 || pcm.numberOfChannels > 2
          || pcm.sampleRate > 48000 || pcm.length * pcm.numberOfChannels * 4 > maxPcmBytes) throw new Error();
        reply(q.id, 'ready');
      } else {
        if (!pcm || !context) throw new Error();
        if ((q.command === 'play' || q.command === 'speed') && ![1, 1.5, 2].includes(q.rate)) throw new Error();
        if (q.command === 'play') {
          if (!Number.isFinite(q.position) || q.position < 0 || q.position >= pcm.duration * 1000) throw new Error();
          detach(); offset = q.position / 1000; rate = q.rate; await start(); reply(q.id, 'playing');
        } else if (q.command === 'pause') { offset = position(); detach(); await context.suspend(); reply(q.id, 'paused'); }
        else {
          const wasPlaying = source !== null; offset = position(); detach(); rate = q.rate;
          if (wasPlaying) await start(); reply(q.id, wasPlaying ? 'playing' : 'paused');
        }
      }
    } catch { bytes?.fill(0); reply(q.id, q.command === 'load' ? 'decode' : 'failed'); dispose(); }
    finally { pending = false; }
  };
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data !== 'msgr-voice-port/1' || event.ports.length !== 1 || port || dead) return;
    port = event.ports[0]; port.onmessage = (event) => { void command(event); }; port.onmessageerror = dispose; port.start();
  });
  window.addEventListener('pagehide', dispose);
})();
