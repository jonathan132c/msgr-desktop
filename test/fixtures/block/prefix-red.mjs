// TEST BUILD ONLY (MSGR-15.7-DESKTOP): the retained PRE-FIX red runs (the fix-cause rubric: the signal before the diff).
// `node test/fixtures/block/prefix-red.mjs <base-commit>` (after `npm run build`) archives the base tree (git archive into
// ./.prefix-red inside this checkout), overlays ONLY this ticket's test files (no production file), builds the base sources and
// writes two logs under retained/:
//   - prefix-red-block-base.log: every new Block / Unblock suite on the base, which has no block path at all (no chats.block*,
//     no chat-block.ts, no block-list client, no Block control), so every new guarantee is red (most at module load).
//   - prefix-red-block-r1.log: the NAMED REGRESSION R1 suite (test/block-sync.test.mjs) alone. It imports only modules the base
//     already has (the block / unblock arrive as the phone's published blockSyncs, the stale flag through the initial-sync merge),
//     so it goes red on its ASSERTIONS: the base's readers OR the stale snapshot flag with the newer block:<aci> '0' key.
// It exits non-zero unless BOTH runs were red, then removes ./.prefix-red. Nothing here is part of `npm run check`; the logs are
// retained once (absolute paths redacted).
// MSGR-11.135-DESKTOP: `node test/fixtures/block/prefix-red.mjs <base-commit> MSGR-11.135` overlays only test/block-ui.test.mjs
// and the chats-ui harness on the base and writes retained/prefix-red-msgr-11-135.log: the three review-nit tests must be red
// on their ASSERTIONS (exactly those three failing, every MSGR-15.7 test in the suite still green), else it exits non-zero.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const base = process.argv[2], mode = process.argv[3] ?? null;
if (!/^[0-9a-f]{7,40}$/.test(base ?? '') || (mode !== null && mode !== 'MSGR-11.135')) {
  process.stderr.write('usage: node test/fixtures/block/prefix-red.mjs <base-commit> [MSGR-11.135]\n'); process.exit(2);
}
export const suites = ['test/chat-block.test.mjs', 'test/chat-block-capability.test.mjs', 'test/block-contract.test.mjs', 'test/block-ui.test.mjs',
  'test/block-messages.test.mjs', 'test/block-sync.test.mjs'];
const r1 = 'test/block-sync.test.mjs';
const nits = mode !== null;
/** The test-only files overlaid on the base (the suites and the fixtures / proposal this ticket added or changed). */
const overlay = nits ? ['test/block-ui.test.mjs', 'test/fixtures/chats/chats-ui.mjs']
  : [...suites, 'test/fixtures/block/state.mjs', 'test/fixtures/chats/chats-ui.mjs', 'contracts/msgr-15-7-desktop.yaml'];
const plan = nits ? [['prefix-red-msgr-11-135.log', ['test/block-ui.test.mjs'], 'the MSGR-11.135-DESKTOP review-nit tests in the Block UI suite', 'MSGR-11.135-DESKTOP']]
  : [['prefix-red-block-base.log', suites, 'every new Block / Unblock suite', 'MSGR-15.7-DESKTOP'], ['prefix-red-block-r1.log', [r1], 'the named regression R1 suite alone', 'MSGR-15.7-DESKTOP']];
/** MSGR-11.135: red on exactly the three nit tests, each failing on an assertion, with every other test green. */
const nitsRed = (out) => {
  const failed = [...out.matchAll(/^✖ (.+?) \(\d/gm)].map((m) => m[1]).filter((n) => !n.startsWith('test/') && n !== 'failing tests:');
  const unique = [...new Set(failed)];
  return unique.length === 3 && unique.every((n) => n.startsWith('MSGR-11.135 nit ')) && /^ℹ pass 4$/m.test(out) && /^ℹ fail 3$/m.test(out)
    && (out.match(/AssertionError \[ERR_ASSERTION\]/g) ?? []).length === 3;
};
const redact = (s) => (s ?? '').split(work).join('<base>/').split(root).join('<repo>/');
const host = `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/block/prefix-red.mjs.`;
await mkdir(new URL('retained/', import.meta.url), { recursive: true });

const runs = [];
await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
try {
  execFileSync('git', ['archive', '--format=tar', '-o', `${work}base.tar`, base], { cwd: root });
  execFileSync('tar', ['-xf', `${work}base.tar`, '-C', work]);
  await rm(`${work}base.tar`);
  await symlink(`${root}node_modules`, `${work}node_modules`, 'dir');
  for (const file of overlay) { await mkdir(new URL('.', `file://${work}${file}`), { recursive: true }); await cp(`${root}${file}`, `${work}${file}`); }
  const build = spawnSync('npm', ['run', 'build'], { cwd: work, encoding: 'utf8' });
  if (build.status !== 0) throw new Error(`base build failed:\n${build.stdout}${build.stderr}`);
  for (const [name, list, what, ticket] of plan) {
    const run = spawnSync(process.execPath, ['--test', '--test-reporter=spec', '--test-timeout=120000', ...list], { cwd: work, encoding: 'utf8', timeout: 900_000 });
    runs.push(nits && run.status !== 0 && !nitsRed(run.stdout) ? 0 : run.status);
    const header = [`# ${ticket} pre-fix red run on the BASE: ${what} (fix-cause rubric: the signal before the diff).`,
      `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
      `# Command: node --test --test-reporter=spec --test-timeout=120000 ${list.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`, host, ''];
    await writeFile(new URL(`retained/${name}`, import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  }
} finally {
  await rm(work, { recursive: true, force: true });
}
process.stdout.write(`${plan.map(([name], i) => `${name}: exit ${runs[i]}`).join('; ')} (under test/fixtures/block/retained/)\n`);
if (runs.length !== plan.length || runs.includes(0)) {
  process.stderr.write(`a pre-fix run was GREEN, did not run${nits ? ', or was not red on exactly the three nit assertions' : ''}: it pins nothing\n`); process.exit(1);
}
