import { cp } from 'node:fs/promises';
// The renderer (index.html, tokens.css, shell.css, link.css, update.js, link.js) and the sandboxed preload.
await cp('src/renderer', 'dist/renderer', { recursive: true });
await cp('src/assets', 'dist/assets', { recursive: true });
await cp('src/preload/preload.cjs', 'dist/preload/preload.cjs');
await cp('src/preload/voice-media.cjs', 'dist/preload/voice-media.cjs');
await cp('src/preload/story-video-media.cjs', 'dist/preload/story-video-media.cjs'); // MSGR-23.25-DESKTOP: the private story video host's preload
await cp('src/preload/voice-record-media.cjs', 'dist/preload/voice-record-media.cjs');
await cp('src/preload/call-media.cjs', 'dist/preload/call-media.cjs'); // MSGR-15.9-DESKTOP: the private call media host's preload
await cp('src/preload/call-devices-media.cjs', 'dist/preload/call-devices-media.cjs');
await cp('src/preload/call-window.cjs', 'dist/preload/call-window.cjs'); // MSGR-15.11-DESKTOP: the call window's own preload
