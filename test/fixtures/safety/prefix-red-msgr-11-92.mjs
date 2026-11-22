// TEST BUILD ONLY (MSGR-11.92-DESKTOP): the retained PRE-FIX red run of the new regressions (the fix-cause rubric: the signal
// before the diff). `node test/fixtures/safety/prefix-red-msgr-11-92.mjs` (after `npm run build` of the UNFIXED
// src/main/messages.ts, src/renderer/safety.js / index.html / workspace.css, with only the new tests in place) runs the tests
// named MSGR-11.92 in test/safety-hold.test.mjs (N2: relay-200 drains re-try a held send with no cool-down) and
// test/safety-ui.test.mjs (N3: focus left on the hidden Mark as verified / Accept; N4: one failed re-read hides the section
// and the changed warning; N5: the digits size repeats --ws-name-size's literal) and writes retained/msgr-11-92-prefix-red.log.
// It exits non-zero when that run was GREEN (it would pin nothing). Nothing here is part of `npm run check`; the log is
// retained once (absolute paths redacted).
import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const suites = ['test/safety-hold.test.mjs', 'test/safety-ui.test.mjs'], pattern = 'MSGR-11\\.92';
const run = spawnSync(process.execPath, ['--test', `--test-name-pattern=${pattern}`, ...suites], { cwd: root, encoding: 'utf8', timeout: 900_000 });
const redact = (s) => (s ?? '').split(root).join('<repo>/');
const header = ['# MSGR-11.92-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff), on the unfixed messages.ts / safety.js / index.html / workspace.css.',
  `# Command: node --test --test-name-pattern=${pattern} ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
  `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/safety/prefix-red-msgr-11-92.mjs.`, ''];
await mkdir(new URL('retained/', import.meta.url), { recursive: true });
await writeFile(new URL('retained/msgr-11-92-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/safety/retained/msgr-11-92-prefix-red.log\n`);
if (run.status === 0) { process.stderr.write('the pre-fix run was GREEN: it pins nothing\n'); process.exit(1); }
