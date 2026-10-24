import { cp } from 'node:fs/promises';
await cp('src/renderer', 'dist/renderer', { recursive: true });
await cp('src/preload/preload.cjs', 'dist/preload/preload.cjs');
