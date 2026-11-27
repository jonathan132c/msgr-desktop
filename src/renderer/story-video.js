'use strict';
// Private sandboxed story video host (MSGR-23.13-DESKTOP), loaded ONLY by story-video.html in its own hidden window
// (story-video-electron.ts). The decrypted MP4 arrives once over the private port (msgr-story-video/1); Chromium decodes it
// from an in-memory blob: here, plays its audio here (M = this element's muted flag) and answers the current frame as RGBA of
// at most `edge` on the long side. The compressed video, the blob: URL and the decoder never enter the conversation renderer.
(() => {
  const protocol = 'msgr-story-video/1', maxBytes = 64 * 1048576, maxMs = 600000, edge = 700, maxSource = 8192;
  let port = null, video = null, url = null, canvas = null, generation = 0, lastId = 0, pending = false, dead = false;
  let width = 0, height = 0, duration = 0;
  const dispose = () => {
    dead = true;
    if (video) { video.pause(); video.removeAttribute('src'); video.load(); video = null; }
    if (url) { URL.revokeObjectURL(url); url = null; }
    if (canvas) { canvas.width = 0; canvas.height = 0; canvas = null; }
    port?.close(); port = null;
  };
  const reply = (id, state, rgba = new Uint8Array(0)) => {
    const zero = state === 'decode' || state === 'failed';
    port?.postMessage({ v: protocol, id, generation, state, muted: video ? video.muted === true : false,
      width: zero ? 0 : width, height: zero ? 0 : height, duration: zero ? 0 : duration, rgba }, rgba.length > 0 ? [rgba.buffer] : []);
  };
  const loaded = (node) => new Promise((resolve, reject) => {
    node.addEventListener('loadeddata', resolve, { once: true });
    node.addEventListener('error', reject, { once: true });
  });
  const command = async (event) => {
    const q = event.data, object = q && typeof q === 'object' && !Array.isArray(q);
    const fields = q?.command === 'load' ? ['bytes'] : q?.command === 'mute' ? ['muted'] : [];
    if (!object || dead || pending || q.v !== protocol || !Number.isSafeInteger(q.id) || q.id !== lastId + 1
      || !Number.isSafeInteger(q.generation) || q.generation < 1 || (generation !== 0 && q.generation !== generation)
      || !['load', 'play', 'pause', 'mute', 'frame'].includes(q.command)
      || Object.keys(q).sort().join() !== ['v', 'id', 'generation', 'command', ...fields].sort().join()) { dispose(); return; }
    generation = q.generation; lastId = q.id; pending = true;
    let bytes = null;
    try {
      if (q.command === 'load') {
        if (video || !(q.bytes instanceof Uint8Array) || q.bytes.length < 12 || q.bytes.length > maxBytes) throw new Error();
        bytes = q.bytes;
        // An ISO base-media file only; the codec is Chromium's decision, never trusted metadata.
        if (String.fromCharCode(...bytes.subarray(4, 8)) !== 'ftyp') throw new Error();
        const blob = new Blob([bytes], { type: 'video/mp4' });
        bytes.fill(0); bytes = null;
        url = URL.createObjectURL(blob);
        const node = document.createElement('video');
        node.muted = false; node.preload = 'auto'; node.playsInline = true;
        video = node;
        const ready = loaded(node);
        node.src = url;
        await ready;
        if (dead) return;
        const ms = Math.round(node.duration * 1000), w = node.videoWidth, h = node.videoHeight;
        if (!Number.isSafeInteger(ms) || ms < 1 || ms > maxMs || !(w >= 1 && w <= maxSource) || !(h >= 1 && h <= maxSource)) throw new Error();
        const scale = Math.min(1, edge / Math.max(w, h));
        width = Math.min(edge, Math.max(1, Math.round(w * scale))); height = Math.min(edge, Math.max(1, Math.round(h * scale))); duration = ms;
        canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
        reply(q.id, 'ready');
      } else {
        if (!video || !canvas) throw new Error();
        if (q.command === 'play') { await video.play(); reply(q.id, 'playing'); }
        else if (q.command === 'pause') { video.pause(); reply(q.id, 'paused'); }
        else if (q.command === 'mute') {
          if (typeof q.muted !== 'boolean') throw new Error();
          video.muted = q.muted; reply(q.id, video.paused ? 'paused' : 'playing');
        } else {
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(video, 0, 0, width, height);
          const pixels = ctx.getImageData(0, 0, width, height);
          ctx.clearRect(0, 0, width, height);
          reply(q.id, 'frame', new Uint8Array(pixels.data.buffer, pixels.data.byteOffset, pixels.data.byteLength));
        }
      }
    } catch { bytes?.fill(0); reply(q.id, q.command === 'load' ? 'decode' : 'failed'); dispose(); }
    finally { pending = false; }
  };
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data !== 'msgr-story-video-port/1' || event.ports.length !== 1 || port || dead) return;
    port = event.ports[0]; port.onmessage = (event) => { void command(event); }; port.onmessageerror = dispose; port.start();
  });
  window.addEventListener('pagehide', dispose);
})();
