// TEST BUILD ONLY (MSGR-16.14-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff).
// `node test/fixtures/release/prefix-red-msgr-16-14.mjs [<base>]` (default origin/main) lays the BASE tree's src/, scripts/, contracts/, docs/, .github/ and package.json out in a
// temporary directory (`git archive`), compiles the base's own src into its dist/ (the repo's node_modules, symlinked) and runs this ticket's five suites (test/release-gate,
// release-check, release-readiness, release-workflow, release-contract) against it through MSGR_RELEASE_SUBJECT (test/fixtures/release/subject.mjs). On the base none of
// the release gate, its evidence parser, the readiness manifest, scripts/release-check.mjs, .github/workflows/release.yml or contracts/msgr-16-14-desktop.yaml exists, so
// every suite must be red. It writes retained/msgr-16-14-prefix-red.log (the command, the host, the exit and the node:test output, absolute paths redacted) and exits
// non-zero unless that run was red. Not part of `npm run check`.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, symlinkSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { arch, platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const base = process.argv[2] ?? 'origin/main';
const suites = ['test/release-gate.test.mjs', 'test/release-check.test.mjs', 'test/release-readiness.test.mjs', 'test/release-workflow.test.mjs', 'test/release-contract.test.mjs'];
const dir = mkdtempSync(join(tmpdir(), 'msgr-release-base-'));
const archive = spawnSync('git', ['archive', '--format=tar', base, 'src', 'tsconfig.json', 'scripts', 'contracts', 'docs', '.github', 'package.json'], { cwd: root, maxBuffer: 1 << 30 });
if (archive.status !== 0) { process.stderr.write(`cannot read the base tree ${base}: ${archive.stderr}\n`); process.exit(2); }
const unpacked = spawnSync('tar', ['-x', '-C', dir], { input: archive.stdout });
if (unpacked.status !== 0) { process.stderr.write('cannot unpack the base tree\n'); process.exit(2); }
// The base's own compiled main process (dist/main of the base sources), so the suites fail on what is MISSING from the base, not on a missing build.
symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'), 'dir');
const built = spawnSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-p', join(dir, 'tsconfig.json')], { cwd: dir, encoding: 'utf8', timeout: 300_000 });
if (built.status !== 0) { process.stderr.write(`cannot compile the base sources: ${built.stdout}${built.stderr}\n`); process.exit(2); }
const run = spawnSync(process.execPath, ['--test', ...suites], { cwd: root, encoding: 'utf8', timeout: 300_000, maxBuffer: 64 << 20, env: { ...process.env, MSGR_RELEASE_SUBJECT: dir } });
await rm(dir, { recursive: true, force: true });
const redact = (s) => (s ?? '').split(root).join('<repo>/').split(dir).join('<base-tree>');
const header = ['# MSGR-16.14-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).',
  `# Base tree: ${base} (src/, scripts/, contracts/, docs/, .github/, package.json laid out in <base-tree>, its src compiled to <base-tree>/dist; the release gate modules are new source).`,
  `# Command: env MSGR_RELEASE_SUBJECT=<base-tree> node --test ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
  `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/release/prefix-red-msgr-16-14.mjs.`, ''];
await mkdir(new URL('retained/', import.meta.url), { recursive: true });
await writeFile(new URL('retained/msgr-16-14-prefix-red.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/release/retained/msgr-16-14-prefix-red.log\n`);
if (run.status === 0) { process.stderr.write('the pre-fix run was GREEN: the tests pin nothing\n'); process.exit(1); }
