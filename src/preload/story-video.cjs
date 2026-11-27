'use strict';
// Private story video host only (MSGR-23.13-DESKTOP). No public invoke bridge or generic IPC is exposed. The port's peer is main.
const { ipcRenderer } = require('electron');
ipcRenderer.once('story-video.port', (event) => {
  if (event.ports.length === 1) window.postMessage('msgr-story-video-port/1', '*', event.ports);
});
