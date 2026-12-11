// TEST BUILD ONLY (MSGR-15.1-DESKTOP): `npm run profile:edit-evidence` (after a fresh build) runs the three editor suites and
// retains their TAP plus a summary under test/fixtures/profile-edit/retained/<digest16>/ (MSGR-11.234-DESKTOP; the digest is
// evidence.mjs's, so a branch that edits index.html adds its own directory and merges cleanly): every case name and result, the
// TAP digests, the source digests the run was made from, and the native-host proofs this environment cannot produce, recorded
// INCOMPLETE (never passed). All three suites run BEFORE anything is written, so a red suite writes nothing and exits non-zero;
// the summary is written last, as the sentinel the gate's setup phase (scripts/source-evidence.mjs) looks for. Every write goes
// through writeEvidence (write-once against main). The static prefix-red / merge-proof logs stay directly under retained/.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { makeDigestDir, writeEvidence } from '../../evidence-dir.mjs';
import { digest, retained, root, sources, suites } from './evidence.mjs';

const cwd = fileURLToPath(root);
const sha = (text) => createHash('sha256').update(text).digest('hex');
const env = { ...process.env };
delete env.NODE_TEST_CONTEXT;
const groups = {}, taps = {};
for (const [name, path] of Object.entries(suites)) {
  const args = ['--test', '--test-reporter=tap', path];
  const run = spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8', timeout: 300_000, maxBuffer: 16 * 1024 * 1024 });
  const tap = (run.stdout ?? '').replaceAll(cwd, './');
  const cases = [...tap.matchAll(/^(not ok|ok) \d+ - (.+)$/gm)].map((m) => ({ name: m[2], ok: m[1] === 'ok' }));
  if (run.status !== 0 || !/^# fail 0$/m.test(tap) || cases.length === 0) throw new Error(`profile edit proof failed: ${name}`);
  taps[name] = tap;
  groups[name] = { command: ['node', ...args], exitCode: 0, tapDigest: sha(tap), cases };
}
const sourceDigest = await digest();
const dir = await makeDigestDir(retained, sourceDigest);
for (const [name, tap] of Object.entries(taps)) await writeEvidence(new URL(`${name}.tap`, dir), tap);
const sourceDigests = Object.fromEntries(await Promise.all(sources.map(async (s) => [s, sha((await readFile(new URL(s, root), 'utf8')).replace(/\r\n/g, '\n'))])));
// No top-level result / status / code field: reportFailed() would read it as a failed run and the set would stay stale.
await writeEvidence(new URL('evidence.json', dir), `${JSON.stringify({ schema: 'msgr-profile-edit-evidence/2', ticket: 'MSGR-15.1-DESKTOP',
  host: `${process.platform}-${process.arch}`, node: process.versions.node, sourceDigest, sourceDigests, groups,
  controlled: 'the production editor, codec, relay client, presigned PUT, picked-file reader, isolated media worker (a separate process) and own-profile resolve path; only the OS dialog and the node:https exchange are faked',
  incomplete: {
    nativeFileDialog: 'INCOMPLETE: the real Electron dialog.showOpenDialog on a native macOS / Windows / Linux host was not driven',
    objectStore: 'INCOMPLETE: no real presigned S3 endpoint received the sealed avatar',
    relayPublication: 'INCOMPLETE: no live msgr-server accepted PUT /v1/profile',
    phoneInterop: 'INCOMPLETE: no phone or other linked device opened the published profile-cipher-v1 record',
    utilityProcess: 'INCOMPLETE here: the worker ran in a forked Node process; the Electron utilityProcess fork is the media probe\'s (test/probe/media.mjs)',
  } }, null, 2)}\n`);
