// MSGR-14.13-DESKTOP retained-evidence bookkeeping: the behaviour suites, the sources their retained output is bound to (a
// change to any of them makes the retained cases / UI report stale: test/voice-record-evidence.test.mjs), the native
// scenarios that stay incomplete until an operator observes them on a credentialed native host.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
export const root = new URL('../../../', import.meta.url), retained = new URL('retained/', import.meta.url);
export const suites = Object.freeze(['test/voice-record.test.mjs', 'test/voice-record-failures.test.mjs', 'test/voice-record-lifecycle.test.mjs',
  'test/voice-record-wire.test.mjs', 'test/voice-record-capability.test.mjs', 'test/voice-record-isolation.test.mjs', 'test/voice-record-privacy.test.mjs',
  'test/voice-record-ui.test.mjs', 'test/voice-own-note.test.mjs']);
export const sources = Object.freeze(['src/main/voice-record.ts', 'src/main/voice-record-media.ts', 'src/main/voice-record-electron.ts', 'src/main/voice-record-boundary.ts',
  'src/main/voice-mux.ts', 'src/main/attachments.ts', 'src/main/voice-boundary.ts', 'src/main/search-boundary.ts', 'src/main/security.ts', 'src/main/main.ts',
  'src/preload/voice-record.cjs', 'src/preload/preload.cjs', 'src/renderer/voice-record.html', 'src/renderer/voice-record.js', 'src/renderer/voice-record-ui.js',
  'src/renderer/index.html', 'src/renderer/workspace.css', 'test/fixtures/voice-record/harness.mjs', 'test/fixtures/voice-record/record-ui.mjs',
  'test/probe/voice-record.mjs', ...suites]);
export async function digest() {
  const h = createHash('sha256');
  for (const path of sources) h.update(path).update('\0').update((await readFile(new URL(path, root), 'utf8')).replace(/\r\n/g, '\n')).update('\0');
  return h.digest('hex');
}
export const nativeScenarios = Object.freeze(['os-microphone-permission', 'physical-microphone', 'os-lock', 'phone-playback', 'attended-release']);
