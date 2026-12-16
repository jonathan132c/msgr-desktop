// TEST BUILD ONLY (MSGR-17.15-DESKTOP): the dummy-channel proof producer; not part of `npm run check`, and the logs are retained once.
//   node test/fixtures/capabilities/dummy-channel.mjs <base-commit>      (cwd: the repository root)
// Everything runs in an os.tmpdir() scratch copy that the finally block removes, so the real src/main/security.ts and
// src/preload/preload.cjs are never written (their sha256 and `git diff --exit-code` are recorded before and after as the
// revert receipt). Sections:
//   A  CANDIDATE: a dummy channel 'dummy.probe' appended to the END of the capability registry AND the preload allowlist;
//      every capability test must still pass (exit 0, '# fail 0').
//   B  AC2 controls on the candidate: the dummy in the registry only, in the preload only, an existing channel removed from
//      the preload only, the same channel removed from the registry only. Each must fail, and the failures must name
//      'the sandboxed preload bridges exactly the registry channels' (the ONE pin of the renderer-facing boundary).
//   C  BASE (pre-fix red): the merge-base tree (git archive) overlaid with ONLY test/capability-pin.mjs and
//      test/capability-pin.test.mjs, the same dummy applied, then the base's capability tests: they must fail (their tail pins).
// If tsc rejects the extra key (CapabilityContract is a mapped type over the registry), the dummy is applied to the emitted
// dist/main/security.js instead (the registry the tests import); the log says which path ran.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { arch, platform, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const base = process.argv[2];
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/capabilities/dummy-channel.mjs <base-commit>\n'); process.exit(2); }
const guarded = ['src/main/security.ts', 'src/preload/preload.cjs'];
const boundaryTest = 'the sandboxed preload bridges exactly the registry channels';
const sourceKey = "'dummy.probe': Object.freeze({ request: Object.freeze({}) as FieldSpec, response: Object.freeze({ schemaVersion: 'number' }) as FieldSpec }),";
const distSpec = "Object.freeze({ request: Object.freeze({}), response: Object.freeze({ schemaVersion: 'number' }) })";
const git = (args, cwd = root) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const sha = (file) => createHash('sha256').update(readFileSync(join(root, file))).digest('hex');
const scratchRoot = mkdtempSync(join(tmpdir(), 'msgr-17-15-'));

function copyWorkingTree(dest) {
  for (const file of git(['ls-files', '--cached', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean)) {
    if (/^test\/.*retained\//.test(file) || !existsSync(join(root, file))) continue;
    mkdirSync(dirname(join(dest, file)), { recursive: true });
    cpSync(join(root, file), join(dest, file));
  }
  symlinkSync(join(root, 'node_modules'), join(dest, 'node_modules'), 'dir');
}
const build = (dir) => spawnSync('npm', ['run', 'build'], { cwd: dir, encoding: 'utf8', maxBuffer: 1 << 28, timeout: 900_000 });
const edit = (dir, file, change) => { const path = join(dir, file); const before = readFileSync(path, 'utf8'); const after = change(before); if (after === before) throw new Error(`${file}: the edit changed nothing`); writeFileSync(path, after); };

/** The preload's frozen list: add a channel at its end, or remove one. */
const preloadAdd = (dir) => edit(dir, 'src/preload/preload.cjs', (t) => t.replace(/(const channels = Object\.freeze\(\[[^\]]*)\]\);/, "$1, 'dummy.probe']);"));
const preloadRemove = (dir, channel) => edit(dir, 'src/preload/preload.cjs', (t) => t.replace(new RegExp(`'${channel.replace('.', '\\.')}',\\s*`), ''));
/** The registry in the emitted JS (what every test imports): rebuild it after the literal, with a channel added or removed. */
function registryWrap(dir, { add = false, remove = null }) {
  edit(dir, 'dist/main/security.js', (t) => {
    const head = 'export const capabilities = Object.freeze({';
    const start = t.indexOf(head), mark = t.indexOf('...screenshotCapabilities', start), close = t.indexOf('\n});', mark);
    if (start < 0 || mark < 0 || close < 0) throw new Error('the emitted registry literal was not found');
    const literal = `const capabilitiesBase = Object.freeze({${t.slice(start + head.length, close)}\n});`;
    const entries = `Object.entries(capabilitiesBase)${remove ? `.filter(([channel]) => channel !== '${remove}')` : ''}`;
    const rebuilt = `\nexport const capabilities = Object.freeze(Object.fromEntries([...${entries}${add ? `, ['dummy.probe', ${distSpec}]` : ''}]));`;
    return t.slice(0, start) + literal + rebuilt + t.slice(close + '\n});'.length);
  });
}

const capabilitySet = (dir) => ['test/capabilities.test.mjs', 'test/capability-pin.test.mjs',
  ...readdirSync(join(dir, 'test')).filter((f) => f.endsWith('-capability.test.mjs')).sort().map((f) => `test/${f}`)]
  .filter((file, i, all) => existsSync(join(dir, file)) && all.indexOf(file) === i);
const redact = (text, dirs) => dirs.reduce((s, [dir, name]) => s.split(dir).join(name), text).split(root).join('<repo>/');
function run(dir, files) {
  const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...files], { cwd: dir, encoding: 'utf8', maxBuffer: 1 << 28, timeout: 1_200_000 });
  const out = `${result.stdout}${result.stderr}`;
  const count = (key) => Number(out.match(new RegExp(`^# ${key} (\\d+)`, 'm'))?.[1] ?? NaN);
  const failing = [...new Set([...out.matchAll(/^\s*not ok \d+ - (.*?)(?: # .*)?$/gm)].map((m) => m[1]))];
  return { status: result.status, signal: result.signal, tests: count('tests'), pass: count('pass'), fail: count('fail'), failing, files,
    excerpt: out.split('\n').filter((l) => /^\s*not ok |^# (tests|suites|pass|fail|cancelled|skipped|todo) /.test(l)) };
}
const describe = (title, r, dir, extra = []) => [`## ${title}`, ...extra, `command: node --test --test-reporter=tap <${r.files.length} files: capabilities.test.mjs, capability-pin.test.mjs, every *-capability.test.mjs>`,
  `exit: ${r.status}${r.signal ? ` (signal ${r.signal})` : ''}`, `# tests ${r.tests}`, `# pass ${r.pass}`, `# fail ${r.fail}`,
  `failing tests (${r.failing.length}):`, ...r.failing.map((name) => `  - ${redact(name, [[dir, '<scratch>/']])}`),
  'TAP excerpt (redacted):', ...r.excerpt.map((l) => `  ${redact(l, [[dir, '<scratch>/']])}`), ''];

const out = [];
let ok = true;
const expect = (condition, message) => { if (!condition) { ok = false; out.push(`UNEXPECTED: ${message}`); } };
const before = guarded.map(sha);
try {
  const head = git(['rev-parse', 'HEAD']).trim(), status = git(['status', '--porcelain']);
  const header = (command) => ['# MSGR-17.15-DESKTOP dummy-channel proof (the signal before the diff; fix-cause rubric).', `# Command: ${command}`, `# Base: ${base}`, `# HEAD: ${head}`,
    `# Working-tree status digest: ${createHash('sha256').update(status).digest('hex').slice(0, 16)} (${status.split('\n').filter(Boolean).length} entries)`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/capabilities/dummy-channel.mjs.`, ''];

  // A. candidate: the dummy at the end of the registry AND the preload; try the source first, then the emitted registry.
  const candidate = join(scratchRoot, 'candidate'); mkdirSync(candidate); copyWorkingTree(candidate);
  edit(candidate, 'src/main/security.ts', (t) => t.replace('...screenshotCapabilities,', `...screenshotCapabilities, ${sourceKey}`));
  preloadAdd(candidate);
  let path = 'source (src/main/security.ts, built by tsc)';
  let built = build(candidate);
  if (built.status !== 0) {
    const reason = `${built.stdout}${built.stderr}`.split('\n').find((l) => /error TS/.test(l)) ?? 'build failed';
    path = `emitted registry (dist/main/security.js): tsc rejected the extra key in src/main/security.ts (${redact(reason, [[candidate, '<scratch>/']])})`;
    rmSync(candidate, { recursive: true, force: true }); mkdirSync(candidate); copyWorkingTree(candidate);
    preloadAdd(candidate);
    built = build(candidate);
    if (built.status !== 0) throw new Error(`candidate build failed:\n${built.stdout}${built.stderr}`);
    registryWrap(candidate, { add: true });
  }
  const clean = join(scratchRoot, 'clean'); mkdirSync(clean); copyWorkingTree(clean);
  if (build(clean).status !== 0) throw new Error('clean build failed');
  const dummyDiff = ["registry (src/main/security.ts, after `...screenshotCapabilities,`):", `+  ${sourceKey}`, "preload (src/preload/preload.cjs, before the closing `]);`):", "+  , 'dummy.probe'"];
  const files = capabilitySet(candidate);
  const a = run(candidate, files);
  expect(a.status === 0 && a.fail === 0 && a.pass > 0, 'section A: every capability test must pass with the dummy appended');
  out.push(...describe('A. candidate: dummy appended to the end of the registry AND the preload', a, candidate, [`dummy path: ${path}`, ...dummyDiff]));

  // B. one-sided controls, each on a fresh copy of the clean build.
  const controls = [['registry only: dummy.probe added', (d) => registryWrap(d, { add: true })], ['preload only: dummy.probe added', (d) => preloadAdd(d)],
    ['preload only: about.status removed', (d) => preloadRemove(d, 'about.status')], ['registry only: about.status removed', (d) => registryWrap(d, { remove: 'about.status' })]];
  for (const [i, [title, apply]] of controls.entries()) {
    const dir = join(scratchRoot, `control-${i}`); cpSync(clean, dir, { recursive: true, verbatimSymlinks: true }); apply(dir);
    const r = run(dir, capabilitySet(dir));
    expect(r.status !== 0 && r.fail > 0, `section B (${title}) must fail`);
    expect(r.failing.some((name) => name.includes(boundaryTest)), `section B (${title}) must name '${boundaryTest}'`);
    out.push(...describe(`B${i + 1}. AC2 control, ${title}`, r, dir));
  }

  // revert receipt
  const after = guarded.map(sha);
  const diff = spawnSync('git', ['diff', '--exit-code', '--', ...guarded], { cwd: root, encoding: 'utf8' });
  expect(before.join() === after.join() && diff.status === 0, 'the real security.ts / preload.cjs changed');
  out.push('## Revert receipt', ...guarded.map((f, i) => `${f} sha256 before ${before[i]} after ${after[i]}`),
    `git diff --exit-code -- ${guarded.join(' ')}: exit ${diff.status} (the dummy only ever lived in the scratch copies, removed on exit)`, '');
  mkdirSync(new URL('retained/', import.meta.url), { recursive: true });
  writeFileSync(new URL('retained/msgr-17-15-dummy-channel.log', import.meta.url), [...header(`node test/fixtures/capabilities/dummy-channel.mjs ${base}`), ...out, ok ? 'RESULT: as expected' : 'RESULT: UNEXPECTED (see above)', ''].join('\n'));

  // C. base: the pre-fix red run.
  const baseDir = join(scratchRoot, 'base'); mkdirSync(baseDir);
  execFileSync('git', ['archive', '--format=tar', '-o', join(scratchRoot, 'base.tar'), base], { cwd: root });
  execFileSync('tar', ['-xf', join(scratchRoot, 'base.tar'), '-C', baseDir]);
  symlinkSync(join(root, 'node_modules'), join(baseDir, 'node_modules'), 'dir');
  for (const file of ['test/capability-pin.mjs', 'test/capability-pin.test.mjs']) cpSync(join(root, file), join(baseDir, file));
  if (path.startsWith('source')) { edit(baseDir, 'src/main/security.ts', (t) => t.replace('...screenshotCapabilities,', `...screenshotCapabilities, ${sourceKey}`)); }
  preloadAdd(baseDir);
  if (build(baseDir).status !== 0) throw new Error('base build failed');
  if (!path.startsWith('source')) registryWrap(baseDir, { add: true });
  const c = run(baseDir, capabilitySet(baseDir));
  const baseOut = describe('C. BASE (pre-fix): the same dummy appended, the base capability tests', c, baseDir,
    [`base: ${base} (git archive), overlaid with ONLY test/capability-pin.mjs and test/capability-pin.test.mjs`, `dummy path: ${path}`]);
  const baseOk = c.status !== 0 && c.fail > 0 && c.failing.some((name) => name.includes('registry holds exactly the reviewed capabilities'));
  writeFileSync(new URL('retained/msgr-17-15-prefix-red.log', import.meta.url), [...header(`node test/fixtures/capabilities/dummy-channel.mjs ${base}`),
    '# Expected RED: the base capability tests, whose tail-anchored pins fail on the appended dummy.', '', ...baseOut,
    baseOk ? 'RESULT: red as expected' : 'RESULT: UNEXPECTED (the base did not go red)', ''].join('\n'));
  ok = ok && baseOk;
  process.stdout.write(`A: pass ${a.pass} fail ${a.fail}; B: ${controls.length} controls; C (base): fail ${c.fail}; ${ok ? 'as expected' : 'UNEXPECTED'}\n`);
} finally {
  rmSync(scratchRoot, { recursive: true, force: true });
}
process.exit(ok ? 0 : 1);
