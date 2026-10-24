import { cp } from 'node:fs/promises';
await cp('src/renderer', 'dist/renderer', { recursive: true });
