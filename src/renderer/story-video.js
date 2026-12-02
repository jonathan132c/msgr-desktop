'use strict';
(() => {
  const protocol = 'msgr-story-video/1', edge = 700, limit = 64 * 1048576;
  const video = document.createElement('video'), canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  document.body.appendChild(video);
  video.muted = true;
  video.preload = 'auto';
  let port, source, last = 0, busy = false;
  const release = () => {
    video.muted = true; video.pause(); video.removeAttribute('src'); video.load();
    if (source) URL.revokeObjectURL(source);
    source = undefined;
    canvas.width = canvas.height = 0;
    port?.close();
  };
  window.addEventListener('pagehide', release, { once: true });
  function load(bytes) {
    return new Promise((resolve, reject) => {
      video.addEventListener('loadeddata', resolve, { once: true });
      video.addEventListener('error', reject, { once: true });
      source = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }));
      new Uint8Array(bytes).fill(0);
      video.src = source;
    });
  }
  async function frame({ v, id, bytes, paused, muted }) {
    if (busy || v !== protocol || id !== last + 1 || typeof paused !== 'boolean' || typeof muted !== 'boolean') return;
    last = id; busy = true;
    try {
      if (id === 1) {
        if (!(bytes instanceof ArrayBuffer) || bytes.byteLength > limit || bytes.byteLength < 16) throw new Error();
        await load(bytes);
      }
      video.muted = muted;
      if (paused) video.pause();
      else if (!video.ended && video.paused) await video.play();
      const scale = Math.min(1, edge / Math.max(video.videoWidth, video.videoHeight));
      const width = Math.max(1, Math.round(video.videoWidth * scale)), height = Math.max(1, Math.round(video.videoHeight * scale));
      const duration = Math.ceil(video.duration * 1000);
      const position = video.ended ? duration : Math.min(duration - 1, Math.floor(video.currentTime * 1000));
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      context.drawImage(video, 0, 0, width, height);
      const rgba = new Uint8Array(context.getImageData(0, 0, width, height).data.buffer);
      try { port.postMessage({ v, id, width, height, rgba, duration, position }); }
      finally { rgba.fill(0); }
    } catch { port.postMessage({ v, id }); release(); } finally { busy = false; }
  }
  window.addEventListener('message', function bind(event) {
    if (event.source !== window || event.data !== 'msgr-story-video-port/1' || event.ports.length !== 1 || port) return;
    window.removeEventListener('message', bind);
    port = event.ports[0];
    port.onmessage = ({ data }) => { if (data && typeof data === 'object') void frame(data); };
    port.start();
  });
})();
