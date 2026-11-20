// TEST BUILD ONLY (MSGR-14.19-DESKTOP). Export the baseline under this worktree, add ONLY observation seams, overlay
// regression tests, build the baseline and retain two independently selected red runs. Neither baseline drop() nor its
// reader cleanup is changed. Missing APIs, build failures, unmatched tests and timeouts are refused as defect evidence.
// Run explicitly through the controller, never as part of npm run check. No plaintext bytes are printed in these cases.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), base = process.argv[2];
if (!/^[0-9a-f]{40}$/.test(base ?? '')) {
  process.stderr.write('usage: node test/fixtures/attachments/prefix-red-zeroing.mjs <full-base-commit>\n'); process.exit(2);
}
const work = await mkdtemp(join(root, '.prefix-red-zeroing-'));
const overlay = ['test/attachments-zeroing.test.mjs', 'test/fixtures/attachments/harness.mjs'];
const instrumentation = [];
const redact = (text) => String(text ?? '').split(`${work}/`).join('<base>/').split(root).join('<repo>/');
const command = (file, args, cwd = work) => spawnSync(file, args, { cwd, encoding: 'utf8', timeout: 900_000,
  maxBuffer: 16 * 1024 * 1024, env: { ...process.env, TMPDIR: join(work, '.tmp'), TMP: join(work, '.tmp'), TEMP: join(work, '.tmp') } });
const requireExit = (run, status, name) => {
  if (run.error || run.signal || run.status !== status) throw new Error(redact(`${name}: exit ${run.status}, signal ${run.signal}, error ${run.error?.message ?? 'none'}\n${run.stdout}${run.stderr}`));
};
const replaceOnce = (text, before, after) => {
  assert.equal(text.split(before).length, 2, `baseline observation anchor must match once: ${before}`);
  return text.replace(before, after);
};
async function instrument(file, transform) {
  const path = join(work, file), before = await readFile(path, 'utf8'), after = transform(before);
  const original = join(work, '.observation-original', file);
  await mkdir(dirname(original), { recursive: true }); await writeFile(original, before); await writeFile(path, after);
  const diff = command('git', ['diff', '--no-index', '--', original, path]);
  requireExit(diff, 1, `observation diff ${file}`);
  instrumentation.push(redact(diff.stdout));
}
const expectedSealers = ['drop', 'paste'].flatMap((source) => [
  ...[3073, 1_048_576 + 3073].map((pushed) => `MSGR-14.19 AC1 eviction ${source} after ${pushed} bytes clears the original sealer allocation`),
  `MSGR-14.19 AC1 stop ${source} clears every original partial sealer allocation synchronously`,
  `MSGR-14.19 AC1 incomplete ${source} send drops and clears the original sealer allocation`,
]);
const selections = [
  { pattern: 'MSGR-14[.]19 AC1', log: 'prefix-red-sealer-drop.log', expected: expectedSealers,
    cause: /MSGR-14\.19 zeroing: (evicted sealer allocation|stopped sealer allocations|incomplete sealer allocation)/ },
  { pattern: 'MSGR-14[.]19 AC2 picker', log: 'prefix-red-picker-read.log',
    expected: ['full', 'short'].map((reads) => `MSGR-14.19 AC2 picker ${reads} reads clear every original allocation after sealing and deliver exact bytes`),
    cause: /MSGR-14\.19 zeroing: picker allocations/ },
];

try {
  await mkdir(join(work, '.tmp'));
  requireExit(command('git', ['archive', '--format=tar', '-o', join(work, 'base.tar'), base], root), 0, 'baseline archive');
  requireExit(command('tar', ['-xf', join(work, 'base.tar'), '-C', work]), 0, 'baseline extraction');
  await rm(join(work, 'base.tar'));
  await symlink(join(root, 'node_modules'), join(work, 'node_modules'), 'dir');
  for (const file of overlay) await cp(join(root, file), join(work, file));

  // The allocation and service factory let the new tests retain the ORIGINAL sealer buffer. No disposal API or cleanup
  // is added to this baseline. Both existing factory calls use the seam, just as the final main-process composition does.
  await instrument('src/main/attachments-codec.ts', (source) => {
    source = replaceOnce(source,
      'export function createChunkSealer(key: Uint8Array, nonce: Uint8Array, size: number): ChunkSealer {',
      'export function createChunkSealer(key: Uint8Array, nonce: Uint8Array, size: number, allocate: (bytes: number) => Buffer = Buffer.alloc): ChunkSealer {');
    return replaceOnce(source, 'buffer = Buffer.alloc(Math.min(chunkPlaintextBytes, Math.max(size, 0)))',
      'buffer = allocate(Math.min(chunkPlaintextBytes, Math.max(size, 0)))');
  });
  await instrument('src/main/attachments.ts', (source) => {
    source = replaceOnce(source, '  random?(bytes: number): Buffer;',
      '  random?(bytes: number): Buffer;\n  createSealer?(key: Uint8Array, nonce: Uint8Array, size: number): ChunkSealer;');
    source = replaceOnce(source, 'export function createAttachments(ports: AttachmentPorts): Attachments {',
      'export function createAttachments(ports: AttachmentPorts): Attachments {\n  const createSealer = ports.createSealer ?? createChunkSealer;');
    source = replaceOnce(source, 's.sealer = createChunkSealer(s.key, s.nonce, s.size)', 's.sealer = createSealer(s.key, s.nonce, s.size)');
    return replaceOnce(source, 'const sealer = createChunkSealer(s.key, s.nonce, plain.length)', 'const sealer = createSealer(s.key, s.nonce, plain.length)');
  });
  // Use the same structural fs interface as the final reader, while preserving the baseline's read/yield/close body.
  const ports = await readFile(join(root, 'src/main/attachment-ports.ts'), 'utf8');
  const depsStart = ports.indexOf('export type PickedFileDeps ='), depsEnd = ports.indexOf('\n/**', depsStart);
  assert.ok(depsStart >= 0 && depsEnd > depsStart, 'final reader observation interface exists');
  const deps = ports.slice(depsStart, depsEnd);
  await instrument('src/main/attachment-ports.ts', (source) => {
    source = replaceOnce(source, 'export async function readPicked(path: string): Promise<PickedFile | null> {',
      `${deps}\nexport async function readPicked(path: string, deps: PickedFileDeps = pickedFileDeps): Promise<PickedFile | null> {`);
    source = replaceOnce(source, 'const info = await stat(path).catch(() => null);', 'const info = await deps.stat(path).catch(() => null);');
    return replaceOnce(source, "const handle = await open(path, 'r');", "const handle = await deps.open(path, 'r');");
  });
  const build = command('npm', ['run', 'build']); requireExit(build, 0, 'baseline build');
  const reports = [];
  for (const selection of selections) {
    const args = ['--test', '--test-reporter=tap', `--test-name-pattern=${selection.pattern}`, 'test/attachments-zeroing.test.mjs'];
    const run = command(process.execPath, args); requireExit(run, 1, 'baseline regression selection');
    const tap = redact(`${run.stdout}${run.stderr}`);
    const failures = [...tap.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]);
    assert.deepEqual([...failures].sort(), [...selection.expected].sort(), 'every selected regression must fail; no unrelated failure is evidence');
    for (const name of selection.expected) {
      const start = tap.indexOf(`- ${name}\n`), end = tap.indexOf('\n# Subtest:', start);
      assert.ok(start >= 0, `selected regression appears: ${name}`);
      const failure = tap.slice(start, end < 0 ? undefined : end);
      assert.match(failure, selection.cause);
      assert.match(failure, /code: 'ERR_ASSERTION'/);
      assert.match(failure, /expected: true/); assert.match(failure, /actual: false/);
      assert.match(failure, /operator: 'strictEqual'/);
    }
    const header = ['# MSGR-14.19-DESKTOP pre-fix plaintext zeroing regression (observation seams only).',
      `# Base: ${base} (git archive). Overlay: ${overlay.join(', ')}.`,
      '# Baseline drop() and read/yield cleanup are unmodified; no dispose API was added.',
      `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute worktree paths redacted.`,
      '# Baseline build: npm run build (exit 0).', `# Command: node ${args.join(' ')} (exit ${run.status}).`,
      `# Validated zeroing assertion failures: ${selection.expected.length}; each observed plaintext before cleanup.`,
      '# Observation-only instrumentation diff follows:', ...instrumentation, '# TAP follows:', tap];
    reports.push({ log: selection.log, text: header.join('\n') });
  }
  // Publish neither artifact unless both selections prove the actual defects.
  for (const report of reports) await writeFile(new URL(`retained/${report.log}`, import.meta.url), report.text);
  process.stdout.write(`Retained ${expectedSealers.length} sealer-drop failures and two picker-read failures under test/fixtures/attachments/retained/.\n`);
} finally { await rm(work, { recursive: true, force: true }); }
