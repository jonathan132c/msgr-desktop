'use strict';
const { ipcRenderer } = require('electron');
ipcRenderer.once('call-devices-media.port', (event) => {
  if (event.ports.length === 1) window.postMessage('msgr-call-devices-port/1', '*', event.ports);
});
