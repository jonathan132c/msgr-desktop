// TEST BUILD ONLY (MSGR-11.250-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the same
// procedure as prefix-red.mjs beside it. `node test/fixtures/screenshot-dot/prefix-red-msgr-11-250.mjs <base-commit>` exports the base tree
// (git archive) into ./.prefix-red inside this checkout, overlays ONLY test inputs (test/shots-dot.test.mjs and the fixtures it loads; no
// production file), builds it with the base sources, runs the MSGR-11.250 tests there and removes ./.prefix-red.
// The receipt retained/msgr-11-250-desktop-prefix-red.log is written ONLY when every required N1 test (transport, avatar-download,
// name-decrypt, avatar-decrypt, decode, received-text) ran and FAILED ON AN ASSERTION: a green run, a timeout, a kill or a load error
// writes nothing and exits non-zero. The controls N1-C* are not required: they pass on the base by construction (the log shows them too).
// Nothing here is part of `npm run check`; the log is a plain .log under test/**/retained/.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2], pattern = 'MSGR-11.250';
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/screenshot-dot/prefix-red-msgr-11-250.mjs <base-commit>\n'); process.exit(2); }
const suite = 'test/shots-dot.test.mjs';
const required = ['transport', 'avatar-download', 'name-decrypt', 'avatar-decrypt', 'decode', 'received-text'].map((name) => `${pattern} N1 ${name}`);
/** The test-only files overlaid on the base. */
const overlay = [suite, 'test/fixtures/profile/harness.mjs', 'test/fixtures/profile/flags.mjs'];
const log = 'msgr-11-250-desktop-prefix-red.log';

await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
try {
  execFileSync('git', ['archive', '--format=tar', '-o', `${work}base.tar`, base], { cwd: root });
  execFileSync('tar', ['-xf', `${work}base.tar`, '-C', work]);
  await rm(`${work}base.tar`);
  await symlink(`${root}node_modules`, `${work}node_modules`, 'dir');
  for (const file of overlay) { await mkdir(new URL('.', `file://${work}${file}`), { recursive: true }); await cp(`${root}${file}`, `${work}${file}`); }
  const build = spawnSync('npm', ['run', 'build'], { cwd: work, encoding: 'utf8' });
  if (build.status !== 0) throw new Error(`base build failed:\n${build.stdout}${build.stderr}`);
  // Asynchronous, with a heartbeat, and a bounded kill: a quiet host must not read as a hang, and a hang must not hang the lane.
  const run = await new Promise((done) => {
    const child = spawn(process.execPath, ['--test', '--test-reporter=tap', `--test-name-pattern=${pattern}`, suite], { cwd: work });
    let stdout = '', stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; }); child.stderr.on('data', (chunk) => { stderr += chunk; });
    const beat = setInterval(() => process.stdout.write('.'), 15_000), kill = setTimeout(() => child.kill('SIGKILL'), 300_000);
    child.on('close', (status, signal) => { clearInterval(beat); clearTimeout(kill); done({ status, signal, stdout, stderr }); });
  });
  const blocks = run.stdout.split(/^(?=\s*(?:not )?ok \d+ - )/m);
  const block = (name) => blocks.find((b) => b.replace(/^\s*(?:not )?ok \d+ - /, '').startsWith(name));
  const missing = required.filter((name) => {
    const b = block(name);
    return !b || !/^\s*not ok /.test(b) || !b.includes("code: 'ERR_ASSERTION'");
  });
  if (run.signal || missing.length) {
    throw new Error(`no receipt: every required test must fail on an assertion (exit ${run.status}, signal ${run.signal}); not red: ${missing.join(' | ') || 'none'}\n${run.stdout}${run.stderr}`);
  }
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = [`# ${pattern}-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).`,
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test --test-reporter=tap --test-name-pattern=${pattern} ${suite}   (exit ${run.status})`,
    `# Required red (each failed on an assertion): ${required.join(', ')}. Controls N1-C* pass on the base by construction and are not required.`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/screenshot-dot/prefix-red-msgr-11-250.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL(`retained/${log}`, import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/screenshot-dot/retained/${log}\n`);
} catch (error) {
  process.stderr.write(`${String(error?.message ?? error)}\n`);
  process.exitCode = 1;
} finally {
  await rm(work, { recursive: true, force: true });
}
