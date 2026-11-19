// TEST BUILD ONLY (MSGR-16.5-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the same
// procedure as fixtures/settings/prefix-red.mjs. `node test/fixtures/appearance/prefix-red.mjs <base-commit>` exports the base tree
// (git archive) into ./.prefix-red inside this checkout, overlays ONLY this ticket's suites and their test fixtures (no production
// file), builds it with the base sources, runs the suites there and writes retained/prefix-red-appearance.log (the command, the
// base, the host and the node:test output, absolute paths redacted), then removes ./.prefix-red. The generated restore proof
// plants a sealed Dark fixture, closes and reopens the real store, and loads the scripts present in that checkout's markup.
// On the base it reaches the missing restore behavior (a measured null data-theme), rather than failing to import a new module.
// The other suites pin the superseded copy and fixed-px type. Not part of `npm run check`; the controller retains the run.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/appearance/prefix-red.mjs <base-commit>\n'); process.exit(2); }
const restoreProof = 'test/appearance-restore-prefix.test.mjs';
export const suites = [restoreProof, 'test/settings-nav-ui.test.mjs', 'test/workspace-ui.test.mjs'];
const overlay = [...suites.filter((file) => file !== restoreProof), 'test/fixtures/appearance/appearance-ui.mjs', 'test/fixtures/settings/dom.mjs', 'test/fixtures/settings/settings-ui.mjs'];
const proofSource = `import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDeviceStore } from '../dist/main/device-store.js';
import { capabilities } from '../dist/main/security.js';
import { fakeSecretStore } from './fixtures/fake-secret-store.mjs';
import { loadAppearanceWindow } from './fixtures/appearance/appearance-ui.mjs';

test('AC1 pre-fix behavior: relaunch restores the sealed Dark choice before input', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'msgr-appearance-prefix-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { store: secrets } = fakeSecretStore();
  const first = await openDeviceStore(dir, secrets);
  assert.equal(first.ok, true);
  try { await first.store.put('inbox', 'appearance', { format: 'msgr-appearance/1', mode: 'dark' }); }
  finally { first.store.close(); }
  const reopened = await openDeviceStore(dir, secrets);
  assert.equal(reopened.ok, true);
  try {
    let handlers = {};
    // The base has no appearance capability. Still load its actual UI and reach the behavioral assertion below.
    if (Object.hasOwn(capabilities, 'appearance.status')) {
      const { createAppearance } = await import('../dist/main/appearance.js');
      const { appearanceBoundary } = await import('../dist/main/appearance-boundary.js');
      handlers = appearanceBoundary(() => createAppearance({ store: () => reopened.store }));
    }
    const w = await loadAppearanceWindow({ handlers, osLight: true });
    await w.idle('relaunch restored');
    assert.equal(w.theme(), 'dark', 'stored Dark is restored before input');
    assert.deepEqual(w.sets(), [], 'restoring never echoes a write');
  } finally { reopened.store.close(); }
});
`;

await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
try {
  execFileSync('git', ['archive', '--format=tar', '-o', `${work}base.tar`, base], { cwd: root });
  execFileSync('tar', ['-xf', `${work}base.tar`, '-C', work]);
  await rm(`${work}base.tar`);
  await symlink(`${root}node_modules`, `${work}node_modules`, 'dir');
  for (const file of overlay) { await mkdir(new URL('.', `file://${work}${file}`), { recursive: true }); await cp(`${root}${file}`, `${work}${file}`); }
  await writeFile(`${work}${restoreProof}`, proofSource);
  const build = spawnSync('npm', ['run', 'build'], { cwd: work, encoding: 'utf8' });
  if (build.status !== 0) throw new Error(`base build failed:\n${build.stdout}${build.stderr}`);
  const run = spawnSync(process.execPath, ['--test', ...suites], { cwd: work, encoding: 'utf8', timeout: 900_000 });
  if (run.status !== 1 || !run.stdout.includes('stored Dark is restored before input') || /ERR_MODULE_NOT_FOUND/.test(`${run.stdout}${run.stderr}`)) {
    throw new Error('pre-fix proof did not reach the expected restore assertion');
  }
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-16.5-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')} and generated ${restoreProof}; built with the base sources.`,
    `# Command: node --test ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/appearance/prefix-red.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/prefix-red-appearance.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/appearance/retained/prefix-red-appearance.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
