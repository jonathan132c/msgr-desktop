// TEST BUILD ONLY (MSGR-14.27-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff) plus
// the guard proofs. `node test/fixtures/link-preview/prefix-red-msgr-14-27.mjs <base-commit>` (after `npm run build`; this
// ticket changes no main-process file, so the current dist/ IS the base's) runs test/link-preview-auto-ui.test.mjs over a copy
// of src/renderer in ./.prefix-red inside this checkout (MSGR_RENDERER_SRC, fixtures/chats/chats-ui.mjs) whose preview.js is:
//   base       the base commit's preview.js (git show): no automatic trigger at all, so every positive half is red;
//   no-dismiss this change with the removal check dropped from autoEligible (R4's "not made again" guard must go red);
//   no-retry-guard this change with the failed-link check dropped (R5 / R9's "no automatic retry" guards must go red);
//   no-off     this change without remembering an answered off (R3's "no further asks" guard must go red).
// The guard halves cannot be red on the base (it has no automatic path to suppress), hence the broken candidates. It writes
// retained/msgr-14-27-prefix-red.log (commands, base, host, each run's node:test output, absolute paths redacted), then removes
// ./.prefix-red. Not part of `npm run check`; the log is retained once.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/link-preview/prefix-red-msgr-14-27.mjs <base-commit>\n'); process.exit(2); }
const suite = 'test/link-preview-auto-ui.test.mjs';
const current = await readFile(`${root}src/renderer/preview.js`, 'utf8');
/** One exact edit of the current preview.js; refuses loudly when the text it breaks is not there. */
const broken = (from, to) => { if (!current.includes(from)) throw new Error(`candidate edit not found: ${from}`); return current.replace(from, to); };
const candidates = [
  ['base', execFileSync('git', ['show', `${base}:src/renderer/preview.js`], { cwd: root, encoding: 'utf8' })],
  ['no-dismiss', broken(' && dismissed.get(ref) !== url', '')],
  ['no-retry-guard', broken(' && autoFailed.get(ref) !== url', '')],
  ['no-off', broken("if (state === 'off') off = true;", '')]];

await rm(work, { recursive: true, force: true });
const redact = (s) => s.split(work).join('<work>/').split(root).join('<repo>/');
const out = ['# MSGR-14.27-DESKTOP pre-fix red run and guard proofs (fix-cause rubric: the signal before the diff).',
  `# Base: ${base}. Each run: MSGR_RENDERER_SRC=<work>/<candidate> node --test ${suite}, the renderer copied from src/renderer with`,
  '# preview.js replaced by the candidate (see test/fixtures/link-preview/prefix-red-msgr-14-27.mjs); dist/ is the current build.',
  `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted.`, ''];
try {
  for (const [name, source] of candidates) {
    const dir = `${work}${name}/`;
    await mkdir(dir, { recursive: true });
    await cp(`${root}src/renderer/`, dir, { recursive: true });
    await writeFile(`${dir}preview.js`, source);
    const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', suite], { cwd: root, encoding: 'utf8', timeout: 900_000,
      env: { ...process.env, MSGR_RENDERER_SRC: dir } });
    // The TAP summary lines (ok / not ok per test, their first failure line); the full diagnostics stay out of the log.
    const lines = redact(`${run.stdout}${run.stderr}`).split('\n');
    const kept = lines.filter((l, i) => /^(not )?ok \d+ /.test(l) || /^# (tests|pass|fail) /.test(l) || /^\s+error: /.test(l) || /^\s+error: [|>]-?$/.test(lines[i - 1] ?? ''));
    out.push(`## candidate ${name} (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`, ...kept, '');
  }
  await writeFile(new URL('retained/msgr-14-27-prefix-red.log', import.meta.url), out.join('\n'));
  process.stdout.write('wrote test/fixtures/link-preview/retained/msgr-14-27-prefix-red.log\n');
} finally {
  await rm(work, { recursive: true, force: true });
}
