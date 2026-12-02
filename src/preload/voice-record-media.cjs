'use strict';
const { ipcRenderer } = require('electron');
ipcRenderer.once('voice-record-media.port', (event) => {
  if (event.ports.length === 1) window.postMessage('msgr-voice-record-port/1', '*', event.ports);
});
