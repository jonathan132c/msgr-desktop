'use strict';
// MSGR-15.9-DESKTOP: the private call media host only. No public invoke bridge or generic IPC is exposed: the one port's peer is
// the main process (call-media-electron.ts), never the workspace.
const { ipcRenderer } = require('electron');
ipcRenderer.once('call-media.port', (event) => {
  if (event.ports.length === 1) window.postMessage('msgr-call-port/1', '*', event.ports);
});
