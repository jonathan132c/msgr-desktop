// Controller-owned pre-fix proof. Run only after a fresh build. Only the renderer scripts are swapped for the base's; the
// main process (incl. this ticket's chats.status revision change) is the current build, so the red is the renderer's.
// Export ONLY base renderer inputs beneath this worktree's ignored .audit directory; never touch another checkout.
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = new URL('../../../', import.meta.url), base = process.argv[process.argv.indexOf('--base') + 1];
if (!/^[0-9a-f]{40}$/.test(base ?? '')) throw new Error('usage: node test/fixtures/toasts/prefix-red.mjs --base <40-hex-commit>');
const work = new URL(`.audit/toasts-prefix-${base}/`, root), files = ['ui.js', 'chats.js', 'search.js', 'multichat.js', 'transcript.js'];
const sha = (s) => createHash('sha256').update(s).digest('hex'), hashes = {};
await mkdir(work, { recursive: true });
try {
  for (const file of files) {
    const path = `src/renderer/${file}`, raw = execFileSync('git', ['show', `${base}:${path}`], { cwd: root });
    hashes[path] = { base: sha(raw), current: sha(await readFile(new URL(path, root))) };
    await writeFile(new URL(file, work), raw);
  }
  const cases = ['AC1-focused-arrival', 'AC2-inactive-column'];
  const args = ['--test', '--test-reporter=tap', `--test-name-pattern=${cases.join('|')}`, 'test/toasts-ui.test.mjs'];
  const run = spawnSync(process.execPath, args, { cwd: root, env: { ...process.env, MSGR_RENDERER_SRC: fileURLToPath(work) }, encoding: 'utf8', timeout: 240000 });
  const redact = (s) => s.split(fileURLToPath(root)).join('<repo>/');
  const output = redact(`${run.stdout ?? ''}${run.stderr ?? ''}`);
  const assertions = ['one focused-arrival toast', 'incoming message appended to its open column'];
  const intended = run.status === 1 && run.signal === null && assertions.every((s) => output.includes(s))
    && !/timed out|ENOENT|ERR_MODULE_NOT_FOUND|SyntaxError/.test(output);
  const receipt = { ticket: 'MSGR-19.3-DESKTOP', base, rendererHashes: hashes, cases, assertions, command: ['node', ...args],
    exitStatus: run.status, signal: run.signal, intendedAssertionFailures: intended, output };
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/prefix-red.json', import.meta.url), JSON.stringify(receipt, null, 2) + '\n');
  if (!intended) throw new Error('pre-fix run did not produce both intended assertion failures; inspect retained/prefix-red.json');
  process.stdout.write('Recorded both intended pre-fix assertion failures. This is not an acceptance pass.\n');
} finally { await rm(work, { recursive: true, force: true }); }
