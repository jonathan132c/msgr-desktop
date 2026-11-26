// TEST BUILD ONLY (MSGR-11.181-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff).
// `node test/fixtures/link-preview/prefix-red-msgr-11-181.mjs <base-commit>` (after `npm run build`; this ticket changes no
// main-process file, so the current dist/ IS the base's) runs test/link-preview-auto-ui.test.mjs over a copy of src/renderer
// in ./.prefix-red inside this checkout (MSGR_RENDERER_SRC, fixtures/chats/chats-ui.mjs) whose preview.js is the base
// commit's (git show): its autoEligible() ignores keyboard focus, so MSGR-11.181 N1 (an expiry while Generate preview has
// focus) goes red while the MSGR-14.27 R1..R9 suite stays green. It writes retained/msgr-11-181-prefix-red.log (command, base,
// host, the node:test summary, absolute paths redacted), then removes ./.prefix-red. Not part of `npm run check`.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/link-preview/prefix-red-msgr-11-181.mjs <base-commit>\n'); process.exit(2); }
const suite = 'test/link-preview-auto-ui.test.mjs';
const source = execFileSync('git', ['show', `${base}:src/renderer/preview.js`], { cwd: root, encoding: 'utf8' });

await rm(work, { recursive: true, force: true });
const redact = (s) => s.split(work).join('<work>/').split(root).join('<repo>/');
const out = ['# MSGR-11.181-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
  `# Base: ${base}. MSGR_RENDERER_SRC=<work>/base node --test ${suite}, the renderer copied from src/renderer with preview.js`,
  '# replaced by the base commit\'s (see test/fixtures/link-preview/prefix-red-msgr-11-181.mjs); dist/ is the current build.',
  `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted.`, ''];
try {
  const dir = `${work}base/`;
  await mkdir(dir, { recursive: true });
  await cp(`${root}src/renderer/`, dir, { recursive: true });
  await writeFile(`${dir}preview.js`, source);
  const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', suite], { cwd: root, encoding: 'utf8', timeout: 900_000,
    env: { ...process.env, MSGR_RENDERER_SRC: dir } });
  // The TAP summary lines (ok / not ok per test, their first failure line); the full diagnostics stay out of the log.
  const lines = redact(`${run.stdout}${run.stderr}`).split('\n');
  const kept = lines.filter((l, i) => /^(not )?ok \d+ /.test(l) || /^# (tests|pass|fail) /.test(l) || /^\s+error: /.test(l) || /^\s+error: [|>]-?$/.test(lines[i - 1] ?? ''));
  out.push(`## candidate base (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`, ...kept, '');
  await writeFile(new URL('retained/msgr-11-181-prefix-red.log', import.meta.url), out.join('\n'));
  process.stdout.write('wrote test/fixtures/link-preview/retained/msgr-11-181-prefix-red.log\n');
} finally {
  await rm(work, { recursive: true, force: true });
}
