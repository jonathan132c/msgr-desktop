'use strict';
(() => {
  // The call-device host page (MSGR-15.14-DESKTOP): lists devices of one kind and reports every change, or acquires EXACTLY the
  // selected devices. It never falls back: an absent chosen device, a track that ends or a device that disappears is a `device`
  // failure, and a device change never re-acquires anything. Media stays in this sandboxed page; only ids and labels (to main)
  // cross, and main never lets an id reach the Settings renderer.
  const protocol = 'msgr-call-devices/1', kinds = ['audioinput', 'audiooutput', 'videoinput'];
  let port, state = 'idle', again = false, running = false;
  const tracks = [];
  let sink = null, held = null;
  const post = (kind, extra = {}) => port.postMessage({ protocol, kind, ...extra });
  const stopAll = () => { for (const track of tracks.splice(0)) track.stop(); sink = null; };
  const fail = (failure) => {
    if (state === 'dead') return;
    state = 'dead'; stopAll(); post('failure', { state: failure });
  };
  const denial = (error) => (error?.name === 'NotAllowedError' || error?.name === 'SecurityError' ? 'denied' : 'device');
  const enumerate = async (device) => (await navigator.mediaDevices.enumerateDevices())
    .filter((d) => d.kind === device && /^[a-zA-Z0-9_-]{1,256}$/.test(d.deviceId)).slice(0, 32);
  const view = (entries) => entries.map(({ deviceId, label }) => ({ id: deviceId, label: label.slice(0, 96) }));
  // One serialized re-read per burst of devicechange events.
  const changes = (work) => {
    again = true;
    if (running) return;
    running = true;
    void (async () => {
      try { while (again && state !== 'dead') { again = false; await work(); } }
      catch { fail('failed'); }
      finally { running = false; }
    })();
  };
  const watch = (device) => {
    state = 'listing';
    const send = async () => { if (state === 'listing') post('devices', { items: view(await enumerate(device)) }); };
    navigator.mediaDevices.addEventListener('devicechange', () => changes(send));
    changes(send);
  };
  const capture = async (constraints, id, wanted) => {
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia(constraints); } catch (error) { fail(denial(error)); return false; }
    const list = wanted === 'audio' ? stream.getAudioTracks() : stream.getVideoTracks(), track = list[0];
    tracks.push(...stream.getTracks());
    if (state !== 'requesting' || list.length !== 1 || stream.getTracks().length !== 1 || !track || (id && track.getSettings().deviceId !== id)) {
      fail('device'); return false;
    }
    track.addEventListener('ended', () => fail('device'), { once: true });
    return track.getSettings().deviceId || '';
  };
  const acquire = async ({ microphone, speaker, camera }) => {
    state = 'requesting';
    const bound = [];
    if (microphone !== null) {
      const got = await capture({ audio: microphone ? { deviceId: { exact: microphone } } : true, video: false }, microphone, 'audio');
      if (got === false) return;
      bound.push(['audioinput', got]);
    }
    if (camera !== null) {
      const got = await capture({ video: camera ? { deviceId: { exact: camera } } : true, audio: false }, camera, 'video');
      if (got === false) return;
      bound.push(['videoinput', got]);
    }
    if (speaker !== '') {
      try { held = new Audio(); await held.setSinkId(speaker); } catch (error) { fail(denial(error)); return; }
      if (held.sinkId !== speaker) { fail('device'); return; }
      bound.push(['audiooutput', speaker]);
    }
    if (state !== 'requesting') return;
    // A chosen device that disappears ends the acquisition; nothing else is ever requested.
    navigator.mediaDevices.addEventListener('devicechange', () => changes(async () => {
      for (const [device, id] of bound) {
        if (id && !(await enumerate(device)).some((d) => d.deviceId === id)) { fail('device'); return; }
      }
      if (tracks.some((track) => track.readyState !== 'live')) fail('device');
    }));
    state = 'live'; post('ready');
  };
  window.addEventListener('message', (event) => {
    if (port || event.source !== window || event.data !== 'msgr-call-devices-port/1' || event.ports.length !== 1) return;
    port = event.ports[0];
    port.onmessage = async ({ data }) => {
      if (data?.protocol !== protocol) { fail('failed'); return; }
      try {
        if (data.kind === 'list' && kinds.includes(data.device) && state === 'idle') { watch(data.device); return; }
        if (data.kind === 'acquire' && state === 'idle' && (data.microphone === null || typeof data.microphone === 'string') &&
            typeof data.speaker === 'string' && (data.camera === null || typeof data.camera === 'string')) { await acquire(data); return; }
        fail('failed');
      } catch { fail('failed'); }
    };
  });
  window.addEventListener('pagehide', () => { state = 'dead'; stopAll(); });
})();
