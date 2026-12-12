// TEST BUILD ONLY (MSGR-11.234-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the
// procedure of prefix-red-msgr-11-206.mjs. `node test/fixtures/profile-edit/prefix-red-msgr-11-234.mjs <base-commit>` exports the
// base tree (git archive) into ./.prefix-red inside this checkout and overlays ONLY the test side of this change:
// test/evidence-prune.test.mjs, test/profile-edit-evidence.test.mjs and test/fixtures/profile-edit/evidence.mjs (new in this
// diff: the digest module the tests import; NO scripts/ file and NOT the writer, so the base scripts and writer are what run).
// No build is needed, these suites import no dist. It runs both suites there and writes retained/msgr-11-234-prefix-red.log (the
// command, the base, the host and the node:test output, absolute paths redacted), then removes ./.prefix-red. Expected red, each
// named test: N1 (the editor's set is not registered in evidenceSets() / currentSets()), the label / stale-producer pin, N3 (no
// retained/<digest16>/), N4 (the writer writes with writeFile to fixed paths), N5 (the four fixed-path files sit in retained/).
// Expected green controls: the prune, heal-retry and writeEvidence-refusal tests, and N2 (a scheme test: its own red is the
// in-test fixed-path control, and test/fixtures/profile-edit/merge-proof-msgr-11-234.mjs drives the real producer). Exits 1 when
// any named test passes on the base (it would pin nothing) or a control fails. Not part of `npm run check`; the log is retained once.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/profile-edit/prefix-red-msgr-11-234.mjs <base-commit>\n'); process.exit(2); }
export const overlay = ['test/evidence-prune.test.mjs', 'test/profile-edit-evidence.test.mjs', 'test/fixtures/profile-edit/evidence.mjs'];
const suites = overlay.filter((file) => file.endsWith('.test.mjs'));
const red = ['MSGR-11.234 N1', 'the gate heals exactly the producers', 'MSGR-11.234 N3', 'MSGR-11.234 N4', 'MSGR-11.234 N5'];
const green = ['prune deletes only stale 16-hex', 'writeEvidence refuses to rewrite', 'heal retries a producer once', 'MSGR-11.234 N2'];

await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
let failed = false;
try {
  execFileSync('git', ['archive', '--format=tar', '-o', `${work}base.tar`, base], { cwd: root });
  execFileSync('tar', ['-xf', `${work}base.tar`, '-C', work]);
  await rm(`${work}base.tar`);
  await symlink(`${root}node_modules`, `${work}node_modules`, 'dir');
  for (const file of overlay) await cp(`${root}${file}`, `${work}${file}`);
  const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...suites], { cwd: work, encoding: 'utf8', timeout: 900_000 });
  const outcome = (prefix) => {
    const line = run.stdout.split('\n').find((l) => /^(not )?ok \d+ - /.test(l) && l.replace(/^(not )?ok \d+ - /, '').startsWith(prefix));
    return line === undefined ? 'missing' : line.startsWith('not ok') ? 'red' : 'green';
  };
  const verdicts = [...red.map((name) => [name, 'red']), ...green.map((name) => [name, 'green'])]
    .map(([name, want]) => { const got = outcome(name); if (got !== want) failed = true; return `# ${got === want ? 'as expected' : 'UNEXPECTED'}: ${name} is ${got} (want ${want})`; });
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/');
  const header = ['# MSGR-11.234-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
    `# Base: ${base} (git archive), overlaid with ONLY the test side: ${overlay.join(', ')} (the last is new in this diff; no scripts/ or writer file).`,
    `# Command: node --test --test-reporter=tap ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/profile-edit/prefix-red-msgr-11-234.mjs.`,
    ...verdicts, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-11-234-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`${verdicts.join('\n')}\npre-fix run exit ${run.status}; wrote test/fixtures/profile-edit/retained/msgr-11-234-prefix-red.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
if (failed) process.exit(1);
