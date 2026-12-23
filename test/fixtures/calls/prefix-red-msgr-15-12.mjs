// TEST BUILD ONLY (MSGR-15.12-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the procedure of
// fixtures/calls/prefix-red-msgr-15-11.mjs. `node test/fixtures/calls/prefix-red-msgr-15-12.mjs <base-commit>` exports the base tree (git archive) into
// ./.prefix-red inside this checkout, overlays ONLY test input (the six new MSGR-15.12 suites and the fixtures they and the shared call harnesses use; no production
// file, no docs), builds it with the base sources and runs every `MSGR-15.12 ` test. It REQUIRES exit 1 and NO passing test: the three suites that import the share
// controller (dist/main/call-share.js, which the base lacks) fail to load with ERR_MODULE_NOT_FOUND, and the protocol and page suites fail on named assertions (the base
// has no `share` reply word, no share command in the media page, and a disabled #call-share); anything else (a green MSGR-15.12 test pins nothing) throws and writes no
// log. test/call-window-layout.test.mjs is not run here: it re-reads a retained Electron report that only the extended layout probe produces.
// Writes retained/msgr-15-12-prefix-red.log (the command, the base, the host and the node:test output, absolute paths redacted), then removes ./.prefix-red. Not part of
// `npm run check`.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/calls/prefix-red-msgr-15-12.mjs <base-commit>\n'); process.exit(2); }
const pattern = '^MSGR-15\\.12 ';
const loading = ['test/call-share.test.mjs', 'test/call-share-chain.test.mjs', 'test/call-share-protection.test.mjs'];
const suites = [...loading, 'test/call-share-media.test.mjs', 'test/call-share-capability.test.mjs', 'test/call-share-ui.test.mjs'];
const overlay = [...suites, 'test/fixtures/calls/share-chain.mjs', 'test/fixtures/calls/share-ports.mjs', 'test/fixtures/calls/media-realm.mjs', 'test/fixtures/calls/state.mjs',
  'test/fixtures/calls/call-window-ui.mjs', 'test/fixtures/messages/harness.mjs'];
const log = 'msgr-15-12-prefix-red.log';

await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
try {
  execFileSync('git', ['archive', '--format=tar', '-o', `${work}base.tar`, base], { cwd: root });
  execFileSync('tar', ['-xf', `${work}base.tar`, '-C', work]);
  await rm(`${work}base.tar`);
  await symlink(`${root}node_modules`, `${work}node_modules`, 'dir');
  for (const file of overlay) { await mkdir(new URL('.', `file://${work}${file}`), { recursive: true }); await cp(`${root}${file}`, `${work}${file}`); }
  // The harnesses read the SHIPPED page and script of the tree under test: here, the base's (no share elements), which is part of the red.
  const build = spawnSync('npm', ['run', 'build'], { cwd: work, encoding: 'utf8' });
  if (build.status !== 0) throw new Error(`base build failed:\n${build.stdout}${build.stderr}`);
  const run = await new Promise((done) => {
    const child = spawn(process.execPath, ['--test', `--test-name-pattern=${pattern}`, ...suites], { cwd: work });
    let stdout = '', stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; }); child.stderr.on('data', (chunk) => { stderr += chunk; });
    const beat = setInterval(() => process.stdout.write('.'), 15_000), kill = setTimeout(() => child.kill('SIGKILL'), 900_000);
    child.on('close', (status, signal) => { clearInterval(beat); clearTimeout(kill); done({ status, signal, stdout, stderr }); });
  });
  const problems = [];
  if (run.status !== 1) problems.push(`expected exit 1, got ${run.status}${run.signal ? ` (${run.signal})` : ''}`);
  if (!/ℹ pass 0\b/.test(run.stdout)) problems.push('a MSGR-15.12 test passed on the base (it pins nothing), or the summary is missing');
  for (const file of loading) if (!new RegExp(`${file.replace(/[.]/g, '\\.')}[\\s\\S]*?ERR_MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND[\\s\\S]*?${file.replace(/[.]/g, '\\.')}`).test(run.stdout)) problems.push(`${file} did not fail to load the missing share controller`);
  for (const name of ['MSGR-15.12 protocol: a share reply is exactly', 'MSGR-15.12 AC1 Share screen is enabled only in a connected video call', 'MSGR-15.12 realm: the display track replaces the track on the EXISTING video sender'])
    if (!run.stdout.includes(`✖ ${name}`)) problems.push(`"${name}" was not red on a named assertion`);
  if (problems.length) throw new Error(`the base is not red exactly as expected, no log written:\n${problems.join('\n')}\n${run.stdout}${run.stderr}`);
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-15.12-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test --test-name-pattern=${pattern} ${suites.join(' ')}   (exit ${run.status})`,
    `# Red set: no MSGR-15.12 test passes on the base. ${loading.join(', ')} fail to load (the base has no dist/main/call-share.js: ERR_MODULE_NOT_FOUND); the media, capability and page suites fail on named assertions (no \`share\` reply word, no share command in the page script, the registry has no share channel, #call-share is disabled with no picker).`,
    '# Not run here: test/call-window-layout.test.mjs (it re-reads the retained Electron report only the extended layout probe, test/layout/call-window.mjs, produces).',
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/calls/prefix-red-msgr-15-12.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL(`retained/${log}`, import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/calls/retained/${log}\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
