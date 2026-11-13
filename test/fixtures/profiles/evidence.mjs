import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export const profileSuites = Object.freeze(['test/profile-codec.test.mjs', 'test/profile-contract.test.mjs', 'test/profile-ports.test.mjs',
  'test/profiles.test.mjs', 'test/profiles-capability.test.mjs', 'test/profiles-ui.test.mjs', 'test/profiles-regression.test.mjs', 'test/profiles-lifecycle.test.mjs']);
export const profileSources = Object.freeze(['src/main/profile-codec.ts', 'src/main/profile-ports.ts', 'src/main/profiles.ts', 'src/main/profile-boundary.ts',
  'package.json', 'src/main/sync.ts', 'src/main/sync-codec.ts', 'src/main/account-sync-codec.ts', 'src/main/account-sync-reducers.ts', 'src/main/username.ts',
  'src/main/messages.ts', 'src/main/messages-codec.ts', 'src/main/account-sync.ts', 'src/main/main.ts', 'src/main/chats.ts', 'src/main/security.ts', 'src/main/device-store.ts',
  'src/main/media-decoder.ts', 'src/main/media-worker.ts', 'src/main/media-protection.ts', 'src/preload/preload.cjs',
  'src/renderer/profiles.js', 'src/renderer/chats.js', 'src/renderer/ui.js', 'src/renderer/multichat.js', 'src/renderer/index.html', 'src/renderer/workspace.css',
  'test/fixtures/profiles/harness.mjs', 'test/fixtures/profiles/ios-vectors.json', 'test/fixtures/profiles/provenance.json', 'test/fixtures/profiles/evidence.mjs',
  'test/fixtures/profiles/write-retained.mjs', 'test/fixtures/chats/chats-ui.mjs', 'test/fixtures/messages/harness.mjs', 'test/fixtures/sync/harness.mjs',
  'test/probe/profiles.mjs', ...profileSuites]);
const root = new URL('../../../', import.meta.url);
export async function profileDigest() {
  const hash = createHash('sha256');
  for (const file of profileSources) hash.update(file).update('\0').update((await readFile(new URL(file, root), 'utf8')).replaceAll('\r\n', '\n')).update('\0');
  return hash.digest('hex');
}
export const pendingObservations = Object.freeze(['Windows/Linux native hosts', 'real OS lock/capture', 'live phone/linked-device edit convergence',
  'live relay/object storage', 'signing', 'operator-attended release checks']);
export const nativeProfileChecks = Object.freeze([
  'profiles: encrypted contact receive refreshes the selected production header and row without reselection',
  'profiles: real utility decoder paints expected pixels in list, header, details and members with visible exported sizes',
  'profiles: own phone and linked-device content refresh the production own presentation',
  'profiles: profile observation contains only relay GETs and credential-free object GETs',
  'profiles: hide/show and emitted lock/unlock erase and restore avatar pixels',
]);
