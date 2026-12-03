import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
export const root = new URL('../../../', import.meta.url), retained = new URL('retained/', import.meta.url);
export const suites = Object.freeze(['test/attachments-codec.test.mjs', 'test/voice-contract.test.mjs', 'test/history-import.test.mjs',
  'test/voice-playback.test.mjs', 'test/voice-capability.test.mjs', 'test/voice-ui.test.mjs', 'test/voice-failures.test.mjs',
  'test/voice-isolation.test.mjs', 'test/voice-lifecycle.test.mjs', 'test/voice-privacy.test.mjs', 'test/voice-phone.test.mjs']);
export const recordingSuites = Object.freeze(['test/voice-record.test.mjs', 'test/voice-record-send.test.mjs']);
export const sources = Object.freeze(['src/main/attachments-codec.ts', 'src/main/attachments.ts', 'src/main/history-import.ts', 'src/main/main.ts',
  'src/main/search.ts', 'src/main/search-api.ts', 'src/main/search-boundary.ts', 'src/main/sync.ts', 'src/main/account-sync.ts', 'src/main/unlink.ts', 'src/main/security.ts',
  'src/main/voice-playback.ts', 'src/main/voice-boundary.ts', 'src/main/voice-lifecycle.ts', 'src/main/voice-media.ts', 'src/main/voice-media-electron.ts',
  'src/preload/preload.cjs', 'src/preload/voice-media.cjs', 'src/renderer/index.html', 'src/renderer/search.js', 'src/renderer/voice.js',
  'src/renderer/voice-media.html', 'src/renderer/voice-media.js', 'src/renderer/workspace.css',
  'test/fixtures/sync/harness.mjs', 'test/fixtures/voice-notes/harness.mjs', 'test/fixtures/voice-notes/make-aac.mjs', 'test/probe/voice.mjs', ...suites]);
export const recordingSources = Object.freeze([...sources, 'src/main/voice-record.ts', 'src/main/voice-record-boundary.ts', 'src/main/voice-record-security.ts',
  'src/main/voice-record-electron.ts', 'src/main/voice-record-host.ts', 'src/main/voice-record-media.ts', 'src/main/voice-mux.ts',
  'src/main/recording-publication.ts', 'src/main/messages.ts', 'src/main/messages-api.ts', 'src/main/chats.ts', 'src/main/device-store.ts', 'src/main/outbox.ts', 'src/main/delivery.ts',
  'src/preload/voice-record-media.cjs', 'src/renderer/voice-record-media.html',
  'src/renderer/voice-record-media.js', 'src/renderer/voice-record-worklet.js', 'src/renderer/voice-record.js',
  'test/fixtures/attachments/harness.mjs', 'test/probe/voice-record.mjs', ...recordingSuites]);
export async function digest(paths = sources) {
  const h = createHash('sha256');
  for (const path of paths) h.update(path).update('\0').update((await readFile(new URL(path, root), 'utf8')).replace(/\r\n/g, '\n')).update('\0');
  return h.digest('hex');
}
export const nativeScenarios = Object.freeze(['os-lock', 'unlink', 'phone-received', 'attended-release']);
