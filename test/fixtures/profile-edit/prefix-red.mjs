// TEST BUILD ONLY (MSGR-15.1-DESKTOP): the retained pre-fix red runs. Runs test/profile-edit.test.mjs (over a fresh build) once
// per broken candidate of fixtures/profile-edit/harness.mjs broken() (MSGR_PROFILE_EDIT_BREAK: one production guarantee removed
// per run) and requires the named behavior tests to go RED, then the production run to be green; a candidate that leaves its
// tests green fails this script (that test would pin nothing). Writes test/fixtures/profile-edit/retained/msgr-15-1-prefix-red.log.
// The pre-change tree itself has no editor (no profile-edit module, boundary or channel): every new suite is red there by import.
import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = new URL('../../../', import.meta.url), cwd = fileURLToPath(root);
const retained = new URL('retained/', import.meta.url);
const suite = 'test/profile-edit.test.mjs';
const expect = {
  refresh: ['MSGR-15.1 AC1: after the 204 the ONE own-profile resolve path refreshes, and the shown name, about and portrait change'],
  strip: ['MSGR-15.1 AC1: name, about and picture publish exactly PUT /v1/profile and the presigned PUT of the sealed avatar, each opening with the shared codec',
    'MSGR-15.1 AC2: a non-image, a malformed image and a PNG are refused as one answer before any upload'],
  truncate: ['MSGR-15.1 AC2: the codec alone refuses a name over 128 bytes, with NUL or empty, a long about and an avatar over 1,048,576 sealed bytes; nothing is published or truncated'],
  '': [],
};
const env = { ...process.env };
delete env.NODE_TEST_CONTEXT;
const lines = [`# MSGR-15.1-DESKTOP pre-fix red runs: node --test --test-reporter=tap ${suite}, one broken candidate per run`,
  `# Node ${process.versions.node} on ${process.platform}-${process.arch}`];
for (const [candidate, names] of Object.entries(expect)) {
  const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', suite], { cwd, env: { ...env, MSGR_PROFILE_EDIT_BREAK: candidate },
    encoding: 'utf8', timeout: 300_000, maxBuffer: 16 * 1024 * 1024 });
  const red = [...(run.stdout ?? '').matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]);
  const label = candidate || 'production (no candidate)';
  for (const name of names) if (!red.includes(name)) throw new Error(`${label}: "${name}" stayed green, so it pins nothing`);
  if (candidate === '' && (run.status !== 0 || red.length !== 0)) throw new Error(`production run is not green: ${red.join('; ')}`);
  lines.push(`## ${label}: exit ${run.status}; red: ${red.length ? red.join(' | ') : 'none'}`);
  lines.push(...(run.stdout ?? '').replaceAll(cwd, './').split('\n').filter((l) => /^(not )?ok \d+ - |^# (tests|pass|fail) /.test(l)));
}
await mkdir(retained, { recursive: true });
await writeFile(new URL('msgr-15-1-prefix-red.log', retained), `${lines.join('\n')}\n`);
