'use strict';
// Private host only. No public invoke bridge or generic IPC is exposed. The port's peer is main, never the workspace.
const { ipcRenderer } = require('electron');
ipcRenderer.once('story-video-media.port', (event) => {
  if (event.ports.length === 1) window.postMessage('msgr-story-video-port/1', '*', event.ports);
});
