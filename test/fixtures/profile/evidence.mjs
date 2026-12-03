import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export const root = new URL('../../../', import.meta.url);
export const retained = new URL('./retained/', import.meta.url);
export const suites = Object.freeze({
  peer: ['test/profiles.test.mjs', 'test/profile-ui.test.mjs'],
  cipher: ['test/profile-codec.test.mjs'],
  surfaces: ['test/profile-ui.test.mjs'],
  privacy: ['test/profiles.test.mjs', 'test/profile-capability.test.mjs', 'test/media-isolation.test.mjs'],
  regressions: ['test/profiles.test.mjs', 'test/profile-capability.test.mjs', 'test/messages.test.mjs', 'test/message-contract.test.mjs',
    'test/account-sync.test.mjs', 'test/account-sync-contract.test.mjs', 'test/sync.test.mjs', 'test/sync-own-devices.test.mjs',
    'test/chats.test.mjs', 'test/chats-capability.test.mjs', 'test/chat-requests-capability.test.mjs', 'test/requests-ui.test.mjs', 'test/quotes.test.mjs',
    'test/search-capability.test.mjs', 'test/unlink.test.mjs', 'test/unlink-ports.test.mjs', 'test/wipe.test.mjs', 'test/attachments-thumbs.test.mjs',
    'test/media-isolation.test.mjs', 'test/capabilities.test.mjs', 'test/security.test.mjs', 'test/architecture-record.test.mjs', 'test/lint-coverage.test.mjs'],
});

const sources = [...new Set(['contracts/msgr-15-18-desktop.yaml', 'src/main/main.ts', 'src/main/profile.ts', 'src/main/profile-codec.ts',
  'src/main/profile-boundary.ts', 'src/main/messages.ts', 'src/main/messages-codec.ts', 'src/main/account-sync.ts', 'src/main/sync.ts',
  'src/main/chats.ts', 'src/main/chats-boundary.ts', 'src/main/quotes.ts', 'src/main/security.ts', 'src/main/profile-security.ts', 'src/main/unlink-ports.ts', 'src/main/attachment-ports.ts',
  'src/main/device-store.ts', 'src/main/diagnostics.ts',
  'src/main/media-protection.ts', 'src/main/media-decoder.ts', 'src/main/media-worker.ts', 'src/preload/preload.cjs',
  'src/renderer/index.html', 'src/renderer/profile.js', 'src/renderer/chats.js', 'src/renderer/requests.js', 'src/renderer/sync.js', 'src/renderer/ui.js', 'src/renderer/workspace.css',
  'test/fixtures/profile/harness.mjs', 'test/fixtures/profile/vectors.json', 'test/fixtures/profile/evidence.mjs',
  'test/fixtures/profile/write-retained.mjs', 'test/fixtures/chats/chats-ui.mjs', 'test/fixtures/messages/harness.mjs',
  'test/fixtures/sync/harness.mjs', 'test/fixtures/attachments/worker-host.mjs', 'test/fixtures/attachments/exif-fixtures.mjs', 'test/probe/profile.mjs',
  'test/profile-evidence.test.mjs', ...Object.values(suites).flat()])].sort();

export async function digest() {
  const hash = createHash('sha256');
  for (const path of sources) hash.update(path).update('\0').update((await readFile(new URL(path, root), 'utf8')).replace(/\r\n/g, '\n')).update('\0');
  return hash.digest('hex');
}

export const casesIn = (tap) => [...tap.matchAll(/^# Subtest: (.+)$/gm)].map((match) => match[1]);
