'use strict';
const { ipcRenderer } = require('electron');
ipcRenderer.once('story-video.port', (event) => {
  if (event.ports.length === 1) window.postMessage('msgr-story-video-port/1', '*', event.ports);
});
