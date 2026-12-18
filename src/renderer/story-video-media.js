'use strict';
// Private sandboxed story video host (MSGR-23.25-DESKTOP). The compressed MP4, its decoded video and the audio never enter the
// workspace renderer: this page decodes with Chromium's <video> on a blob URL it makes itself (its in-memory partition, a CSP
// of media-src blob: only), plays the audio itself, and posts bounded RGBA frames to main over the private port. Main re-derives
// every message (story-video.ts) and answers the renderer only through the typed registry.
(() => {
  const protocol = 'msgr-story-video/1', maxBytes = 100 * 1048576, maxSeconds = 600, edge = 720, fps = 30;
  let port = null, generation = 0, lastId = 0, pending = false, dead = false, seq = 0, durationMs = 0, outW = 0, outH = 0, lastPost = -1000;
  let video = null, url = null, canvas = null, ctx = null, pumping = false;
  // Bound the container BEFORE Chromium allocates anything: ftyp first, at most 8 levels and 65536 boxes, exactly one video track
  // (avc1 / avc3 / hvc1 / hev1) and at most one mp4a track, no fragments, encryption or compressed movie box, every track at most 600 s.
  const boundedMp4 = (bytes) => {
    const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let boxes = 0, moov = 0, videos = 0, audios = 0, longest = 0;
    const u32 = (at) => data.getUint32(at), text = (at) => String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
    const inTrack = ['mdia', 'minf', 'stbl'], refusedBox = ['moof', 'cmov', 'sinf', 'encv', 'enca'];
    const scan = (begin, end, depth, track) => {
      if (depth > 8) throw new Error();
      for (let at = begin; at < end;) {
        if (++boxes > 65536 || at + 8 > end) throw new Error();
        let size = u32(at);
        if (size === 0) size = end - at;
        const kind = text(at + 4), body = at + 8, limit = at + size;
        if (size < 8 || limit > end || refusedBox.includes(kind)) throw new Error();
        if (kind === 'moov') { if (depth !== 0 || ++moov > 1) throw new Error(); scan(body, limit, depth + 1, null); }
        else if (kind === 'trak') {
          if (depth !== 1) throw new Error();
          const t = { codec: '', seconds: 0 };
          scan(body, limit, depth + 1, t);
          if (t.codec === '' || t.seconds <= 0) throw new Error();
          if (t.codec === 'mp4a') audios++; else videos++;
          longest = Math.max(longest, t.seconds);
        } else if (inTrack.includes(kind)) { if (!track) throw new Error(); scan(body, limit, depth + 1, track); }
        else if (kind === 'mdhd') {
          if (!track || track.seconds !== 0) throw new Error();
          const v1 = bytes[body] === 1;
          if (bytes[body] > 1 || body + (v1 ? 32 : 20) > limit) throw new Error();
          const scale = v1 ? u32(body + 20) : u32(body + 12), ticks = v1 ? u32(body + 28) : u32(body + 16);
          if (v1 && u32(body + 24) !== 0) throw new Error();
          if (scale < 1 || scale > 1_000_000 || ticks < 1 || ticks > maxSeconds * scale) throw new Error();
          track.seconds = ticks / scale;
        } else if (kind === 'stsd') {
          if (!track || track.codec !== '' || body + 16 > limit || u32(body + 4) !== 1 || u32(body + 8) < 8 || body + 8 + u32(body + 8) > limit) throw new Error();
          track.codec = text(body + 12);
          if (!['avc1', 'avc3', 'hvc1', 'hev1', 'mp4a'].includes(track.codec)) throw new Error();
        }
        at = limit;
      }
    };
    if (text(4) !== 'ftyp') throw new Error();
    scan(0, bytes.length, 0, null);
    if (moov !== 1 || videos !== 1 || audios > 1 || longest <= 0) throw new Error();
  };
  const dispose = () => {
    dead = true;
    if (video) { video.onended = null; video.onerror = null; video.pause(); video.removeAttribute('src'); video.load(); video = null; }
    if (url) { URL.revokeObjectURL(url); url = null; }
    if (canvas) { canvas.width = 0; canvas.height = 0; canvas = null; ctx = null; }
    port?.close(); port = null;
  };
  const reply = (id, state) => {
    const ok = state === 'ready' || state === 'ok';
    port?.postMessage({ v: protocol, kind: 'reply', id, generation, state, duration: ok ? durationMs : 0, width: ok ? outW : 0, height: ok ? outH : 0,
      paused: video ? video.paused : true, muted: video ? video.muted : false });
  };
  const note = (kind) => port?.postMessage({ v: protocol, kind, generation });
  const postFrame = () => {
    ctx.drawImage(video, 0, 0, outW, outH);
    const rgba = new Uint8Array(ctx.getImageData(0, 0, outW, outH).data.buffer);
    const position = Math.min(durationMs, Math.max(0, Math.round(video.currentTime * 1000)));
    port.postMessage({ v: protocol, kind: 'frame', generation, seq: ++seq, position, width: outW, height: outH, rgba }, [rgba.buffer]);
  };
  // One frame per presented video frame, at most fps a second; main keeps only the latest.
  const pump = () => {
    if (dead || !video) return;
    video.requestVideoFrameCallback(() => {
      if (dead || !video) return;
      const at = performance.now();
      if (at - lastPost >= 1000 / fps - 2) { lastPost = at; postFrame(); }
      pump();
    });
  };
  const load = async (q) => {
    if (video || !(q.bytes instanceof Uint8Array) || q.bytes.length < 12 || q.bytes.length > maxBytes) throw new Error();
    const bytes = q.bytes;
    let blob;
    try { boundedMp4(bytes); blob = new Blob([bytes], { type: 'video/mp4' }); } finally { bytes.fill(0); }
    url = URL.createObjectURL(blob);
    const v = document.createElement('video');
    // Every load starts MUTED and PAUSED: the viewer's own mute / pause intent is applied (unmute, play) before any sound or picture.
    v.preload = 'auto'; v.playsInline = true; v.muted = true; v.disablePictureInPicture = true; v.disableRemotePlayback = true;
    video = v;
    await new Promise((ok, no) => { v.onloadedmetadata = ok; v.onerror = () => no(new Error()); v.src = url; });
    // MSGR-11.275 nit 4: wait for the first frame's data, so the poster frame posted after `ready` is a picture (a hang here is bounded by main's deadline).
    if (v.readyState < 2) await new Promise((ok, no) => { v.onloadeddata = ok; v.onerror = () => no(new Error()); });
    const seconds = v.duration, longEdge = Math.max(v.videoWidth, v.videoHeight);
    if (dead || !Number.isFinite(seconds) || seconds <= 0 || seconds > maxSeconds + 1 || !(longEdge > 0) || longEdge > 8192 || !(v.videoWidth > 0) || !(v.videoHeight > 0)
      || typeof v.requestVideoFrameCallback !== 'function') throw new Error();
    const scale = Math.min(1, edge / longEdge);
    outW = Math.max(1, Math.round(v.videoWidth * scale)); outH = Math.max(1, Math.round(v.videoHeight * scale));
    durationMs = Math.min(maxSeconds * 1000, Math.max(1, Math.round(seconds * 1000)));
    canvas = document.createElement('canvas'); canvas.width = outW; canvas.height = outH;
    ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error();
    v.onerror = () => { if (!dead) { note('failed'); dispose(); } };
    v.onended = () => { if (!dead) { note('ended'); dispose(); } };
    return !dead;
  };
  const command = async (event) => {
    const q = event.data, object = q && typeof q === 'object' && !Array.isArray(q);
    const fields = q?.command === 'load' ? ['bytes'] : [];
    if (!object || dead || pending || q.v !== protocol || !Number.isSafeInteger(q.id) || q.id !== lastId + 1
      || !Number.isSafeInteger(q.generation) || q.generation < 1 || (generation !== 0 && q.generation !== generation)
      || !['load', 'play', 'pause', 'mute', 'unmute'].includes(q.command)
      || Object.keys(q).sort().join() !== ['v', 'id', 'generation', 'command', ...fields].sort().join()) { dispose(); return; }
    generation = q.generation; lastId = q.id; pending = true;
    try {
      // MSGR-11.275 nit 4: ONE poster frame (seq 1, the load position) right after `ready` (never before it: main reads an earlier frame as
      // unsolicited), still muted and paused, so a story held before it loaded shows its first picture. The frame loop starts on the first play.
      if (q.command === 'load') { if (await load(q)) { reply(q.id, 'ready'); try { postFrame(); } catch { dispose(); } } }
      else {
        if (!video) throw new Error();
        if (q.command === 'play') { await video.play(); if (!pumping) { pumping = true; pump(); } } // the frame loop starts once, on the first play
        else if (q.command === 'pause') video.pause();
        else video.muted = q.command === 'mute';
        reply(q.id, 'ok');
      }
    } catch { if (q.bytes instanceof Uint8Array) q.bytes.fill(0); reply(q.id, q.command === 'load' ? 'decode' : 'failed'); dispose(); }
    finally { pending = false; }
  };
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data !== 'msgr-story-video-port/1' || event.ports.length !== 1 || port || dead) return;
    port = event.ports[0]; port.onmessage = (event) => { void command(event); }; port.onmessageerror = dispose; port.start();
  });
  window.addEventListener('pagehide', dispose);
})();
