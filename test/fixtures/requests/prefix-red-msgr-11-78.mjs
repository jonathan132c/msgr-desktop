// TEST BUILD ONLY (MSGR-11.78-DESKTOP): the retained PRE-FIX red run of the new regressions (the fix-cause rubric: the signal
// before the diff). `node test/fixtures/requests/prefix-red-msgr-11-78.mjs` (after `npm run build` of the UNFIXED
// src/renderer/requests.js, with only the new tests in place) runs the tests named MSGR-11.78 in test/requests-ui.test.mjs
// (N1: Close after the last Accept focuses the hidden summary row; N2: in-flight Accept buttons are never disabled / aria-busy)
// and writes retained/msgr-11-78-prefix-red.log. It exits non-zero when that run was GREEN (it would pin nothing). Nothing
// here is part of `npm run check`; the log is retained once (absolute paths redacted).
import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const suites = ['test/requests-ui.test.mjs'], pattern = 'MSGR-11\\.78';
const run = spawnSync(process.execPath, ['--test', `--test-name-pattern=${pattern}`, ...suites], { cwd: root, encoding: 'utf8', timeout: 900_000 });
const redact = (s) => (s ?? '').split(root).join('<repo>/');
const header = ['# MSGR-11.78-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff), on the unfixed src/renderer/requests.js.',
  `# Command: node --test --test-name-pattern=${pattern} ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
  `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/requests/prefix-red-msgr-11-78.mjs.`, ''];
await mkdir(new URL('retained/', import.meta.url), { recursive: true });
await writeFile(new URL('retained/msgr-11-78-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/requests/retained/msgr-11-78-prefix-red.log\n`);
if (run.status === 0) { process.stderr.write('the pre-fix run was GREEN: it pins nothing\n'); process.exit(1); }
