// TEST BUILD ONLY (MSGR-15.1-DESKTOP): `npm run profile:edit-evidence` (after a fresh build) runs the three editor suites and
// retains their TAP plus a summary under test/fixtures/profile-edit/retained/: every case name and result, the TAP digests, the
// source digests the run was made from, and the native-host proofs this environment cannot produce, recorded INCOMPLETE (never
// passed). A red suite writes nothing and exits non-zero.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = new URL('../../../', import.meta.url), cwd = fileURLToPath(root);
const retained = new URL('retained/', import.meta.url);
const suites = { service: 'test/profile-edit.test.mjs', capability: 'test/profile-edit-capability.test.mjs', ui: 'test/profile-edit-ui.test.mjs' };
const sources = ['src/main/profile-edit.ts', 'src/main/profile-edit-ports.ts', 'src/main/profile-edit-boundary.ts', 'src/main/profile-codec.ts',
  'src/renderer/profile-edit.js', 'src/renderer/profile-edit.css', 'src/renderer/index.html'];
const sha = (text) => createHash('sha256').update(text).digest('hex');
const env = { ...process.env };
delete env.NODE_TEST_CONTEXT;
await mkdir(retained, { recursive: true });
const groups = {};
for (const [name, path] of Object.entries(suites)) {
  const args = ['--test', '--test-reporter=tap', path];
  const run = spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8', timeout: 300_000, maxBuffer: 16 * 1024 * 1024 });
  const tap = (run.stdout ?? '').replaceAll(cwd, './');
  const cases = [...tap.matchAll(/^(not ok|ok) \d+ - (.+)$/gm)].map((m) => ({ name: m[2], ok: m[1] === 'ok' }));
  if (run.status !== 0 || !/^# fail 0$/m.test(tap) || cases.length === 0) throw new Error(`profile edit proof failed: ${name}`);
  await writeFile(new URL(`${name}.tap`, retained), tap);
  groups[name] = { command: ['node', ...args], exitCode: 0, tapDigest: sha(tap), cases };
}
const sourceDigests = Object.fromEntries(await Promise.all(sources.map(async (s) => [s, sha(await readFile(new URL(s, root)))])));
await writeFile(new URL('evidence.json', retained), `${JSON.stringify({ schema: 'msgr-profile-edit-evidence/1', ticket: 'MSGR-15.1-DESKTOP',
  host: `${process.platform}-${process.arch}`, node: process.versions.node, sourceDigests, groups,
  controlled: 'the production editor, codec, relay client, presigned PUT, picked-file reader, isolated media worker (a separate process) and own-profile resolve path; only the OS dialog and the node:https exchange are faked',
  incomplete: {
    nativeFileDialog: 'INCOMPLETE: the real Electron dialog.showOpenDialog on a native macOS / Windows / Linux host was not driven',
    objectStore: 'INCOMPLETE: no real presigned S3 endpoint received the sealed avatar',
    relayPublication: 'INCOMPLETE: no live msgr-server accepted PUT /v1/profile',
    phoneInterop: 'INCOMPLETE: no phone or other linked device opened the published profile-cipher-v1 record',
    utilityProcess: 'INCOMPLETE here: the worker ran in a forked Node process; the Electron utilityProcess fork is the media probe\'s (test/probe/media.mjs)',
  } }, null, 2)}\n`);
