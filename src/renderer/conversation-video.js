'use strict';
(() => {
  const transcript = document.getElementById('transcript');
  if (!transcript) return;
  const bridge = window.msgr;
  let active = null, opening = false, generation = 0;
  const stop = () => {
    generation++;
    if (!active) return;
    const { player, url, button } = active;
    active = null;
    player.pause();
    player.removeAttribute('src');
    player.load();
    player.remove();
    URL.revokeObjectURL(url);
    button.disabled = false;
  };
  const watch = async () => {
    if (!active) return;
    const current = active;
    const protection = await bridge.invoke('attachments.thumbnail', { messageRef: '' }).catch(() => null);
    if (active !== current) return;
    if (!protection || protection.state === 'protected' || document.hidden || !transcript.contains(current.player)) stop();
    else setTimeout(watch, 1000);
  };
  const play = async (row, box, button, note) => {
    if (opening || document.hidden) return;
    stop();
    const requested = generation;
    opening = true;
    button.disabled = true;
    note.textContent = 'Opening video…';
    try {
      const media = await bridge.invoke('attachments.video', { messageRef: row.dataset.messageRef });
      if (requested !== generation || document.hidden || !transcript.contains(box)) {
        media.bytes.fill(0);
        return;
      }
      if (media.state !== 'ready') { note.textContent = 'Video unavailable'; return; }
      const url = URL.createObjectURL(new Blob([media.bytes], { type: media.mime }));
      media.bytes.fill(0);
      const player = document.createElement('video');
      player.className = 'msg-file-video';
      player.controls = true;
      player.playsInline = true;
      player.setAttribute('aria-label', 'Conversation video');
      player.addEventListener('error', () => {
        if (active?.player === player) { stop(); note.textContent = 'Video unavailable'; }
      });
      active = { player, url, button };
      note.textContent = '';
      player.src = url;
      box.appendChild(player);
      void player.play().catch(() => undefined);
      setTimeout(watch, 1000);
    } catch {
      if (requested === generation) note.textContent = 'Video unavailable';
    } finally {
      opening = false;
      if (!active) button.disabled = false;
    }
  };
  const reconcile = () => {
    if (active && !transcript.contains(active.player)) stop();
    for (const row of transcript.querySelectorAll('[data-kind="video"]')) {
      const box = row.querySelector('.msg-file');
      if (!box) continue;
      let button = box.querySelector('[data-action="play-video"]');
      if (!button) {
        const note = document.createElement('span');
        note.className = 'msg-file-state';
        note.setAttribute('role', 'status');
        button = document.createElement('button');
        button.type = 'button';
        button.className = 'msg-file-action';
        button.dataset.action = 'play-video';
        button.textContent = 'Play video';
        button.addEventListener('click', (event) => { if (event.isTrusted === true) void play(row, box, button, note); });
        box.append(button, note);
      }
      button.hidden = box.dataset.state !== 'ready' && box.dataset.state !== 'sent';
    }
  };
  new MutationObserver(reconcile).observe(transcript, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-state'] });
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
  window.addEventListener('pagehide', stop);
  reconcile();
})();
