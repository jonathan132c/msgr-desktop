'use strict';
// MSGR-14.13-DESKTOP: private capture host only. No public invoke bridge or generic IPC is exposed. The port's peer is main.
const { ipcRenderer } = require('electron');
ipcRenderer.once('voice-record.port', (event) => {
  if (event.ports.length === 1) window.postMessage('msgr-voice-record-port/1', '*', event.ports);
});
