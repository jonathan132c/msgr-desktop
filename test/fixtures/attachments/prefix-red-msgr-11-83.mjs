// TEST BUILD ONLY (MSGR-11.83-DESKTOP): the retained PRE-FIX red run of the new regressions (the fix-cause rubric: the signal
// before the diff). `node test/fixtures/attachments/prefix-red-msgr-11-83.mjs` (after `npm run build` of the UNFIXED
// src/main/image-metadata.ts, media-decoder.ts and attachments.ts, with only the new tests in place) runs the tests named
// MSGR-11.83 (N1 APP14 Adobe kept, N3 HEIF / JPEG XL refused in both signature lists in image-metadata.test.mjs; N2 a dropped
// slot's sanitized bytes zeroed in attachments-zeroing.test.mjs; N3 send refusal, N4 first-chunk-only signature check, N5 sliced
// image sealing in attachments-exif.test.mjs) and writes retained/msgr-11-83-prefix-red.log. It exits non-zero when that run
// was GREEN (it would pin nothing). Nothing here is part of `npm run check`; the log is retained once (absolute paths redacted).
import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const suites = ['test/image-metadata.test.mjs', 'test/attachments-zeroing.test.mjs', 'test/attachments-exif.test.mjs'], pattern = 'MSGR-11\\.83';
const run = spawnSync(process.execPath, ['--test', `--test-name-pattern=${pattern}`, ...suites], { cwd: root, encoding: 'utf8', timeout: 900_000 });
const redact = (s) => (s ?? '').split(root).join('<repo>/');
const header = ['# MSGR-11.83-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff), on the unfixed src/main/image-metadata.ts, media-decoder.ts and attachments.ts.',
  `# Command: node --test --test-name-pattern=${pattern} ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
  `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/attachments/prefix-red-msgr-11-83.mjs.`, ''];
await mkdir(new URL('retained/', import.meta.url), { recursive: true });
await writeFile(new URL('retained/msgr-11-83-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/attachments/retained/msgr-11-83-prefix-red.log\n`);
if (run.status === 0) { process.stderr.write('the pre-fix run was GREEN: it pins nothing\n'); process.exit(1); }
