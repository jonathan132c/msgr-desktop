// TEST BUILD ONLY (MSGR-14.26-DESKTOP): the retained PRE-FIX red run (the fix-cause rubric: the signal before the diff), the same
// procedure as fixtures/settings/prefix-red.mjs. `node test/fixtures/transcript/prefix-red.mjs <base-commit> [ticket]` exports the
// base tree (git archive) into ./.prefix-red inside this checkout, overlays ONLY the ticket's test files and their fixture (no
// production file), builds it with the base sources, runs the suites there and writes retained/<ticket>-prefix-red.log (the
// command, the base, the host and the node:test output, absolute paths redacted), then removes ./.prefix-red. Not part of
// `npm run check`; each log is retained once.
//   - MSGR-14.26 (the default): transcript-ui.test.mjs. Expected red: the tests named MSGR-14.26 AC1 (the base transcript.js
//     measures the scroll event of its own pin, delivered after the new bubble re-wrapped, as the reader scrolling away, and
//     stops following); every other test in the suite, the MSGR-14.26 regression included, green.
//   - MSGR-21.3: message-motion-ui / transcript-ui / typing-ui / workspace-ui. Expected red: the tests named MSGR-21.3 that need the change (the
//     base search.js marks no arrival, re-derives a send only on its tick and never writes #typing data-out; the base
//     workspace.css has no motion keyframes); the never-animated cases (nothing is ever marked on the base) and every
//     other test, the MSGR-13.10 / MSGR-14.26 transcript and MSGR-14.3 typing tests included, green.
//   - MSGR-14.28: emoji-only / emoji-only-ui (with the chat-list harness that loads emoji-only.js). Expected red: every test
//     named MSGR-14.28 (the base ships no emoji-only.js, so no count and no global; the base search.js tags no row; the base
//     workspace.css has no emoji-only rule).
//   - MSGR-11.193: emoji-only / emoji-only-ui. Expected red: the tests named MSGR-11.193 N1 (the base workspace.css plays the
//     accent-filling send-in on an emoji-only own row) and N2 (the base emojiOnlyCount counts past the third emoji); every
//     MSGR-14.28 test green.
//   - MSGR-6.11: group-author-ui / quote-ui (whose row() helper learned to skip the author line). Expected red: every test named
//     MSGR-6.11 that reads the author line (the base search.js draws none: AC1 text / attachment+voice / navigated window, AC2 own +
//     system (its control row), AC2 / AC3 roster change, AC3 profile / synced name / preview column, AC4 accessible order and R1,
//     R3, R5, R6, R7 structure) and the shipped-CSS pin; green: the AC2 direct / Note to Self negative and R2 (the chip quotes the
//     text), which hold on the base because nothing draws there, whose red proof is
//     fixtures/transcript/broken-candidate-msgr-6-11.mjs, and every quote-ui test.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const runs = Object.freeze({
  'MSGR-14.26': { suites: ['test/transcript-ui.test.mjs'], log: 'msgr-14-26-prefix-red.log' },
  'MSGR-21.3': { suites: ['test/message-motion-ui.test.mjs', 'test/transcript-ui.test.mjs', 'test/typing-ui.test.mjs', 'test/workspace-ui.test.mjs'], log: 'msgr-21-3-prefix-red.log' },
  'MSGR-14.28': { suites: ['test/emoji-only.test.mjs', 'test/emoji-only-ui.test.mjs'], fixtures: ['test/fixtures/chats/chats-ui.mjs'], log: 'msgr-14-28-prefix-red.log' },
  'MSGR-11.193': { suites: ['test/emoji-only.test.mjs', 'test/emoji-only-ui.test.mjs'], fixtures: ['test/fixtures/chats/chats-ui.mjs'], log: 'msgr-11-193-prefix-red.log' },
  'MSGR-6.11': { suites: ['test/group-author-ui.test.mjs', 'test/quote-ui.test.mjs'], log: 'msgr-6-11-prefix-red.log' },
});
const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.prefix-red/`;
const [base, ticket = 'MSGR-14.26'] = process.argv.slice(2);
if (!/^[0-9a-f]{7,40}$/.test(base ?? '') || !Object.hasOwn(runs, ticket)) {
  process.stderr.write(`usage: node test/fixtures/transcript/prefix-red.mjs <base-commit> [${Object.keys(runs).join(' | ')}]\n`); process.exit(2);
}
export const suites = runs[ticket].suites;
const overlay = [...suites, 'test/fixtures/transcript/transcript-ui.mjs', ...(runs[ticket].fixtures ?? [])];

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
  const run = spawnSync(process.execPath, ['--test', ...suites], { cwd: work, encoding: 'utf8', timeout: 900_000 });
  const redact = (s) => s.split(work).join('<base>/').split(root).join('<repo>/').replace(/[ \t]+$/gm, '');
  const header = [`# ${ticket}-DESKTOP pre-fix red run (fix-cause rubric: the signal before the diff).`,
    `# Base: ${base} (git archive), overlaid with ONLY these test files: ${overlay.join(', ')}; built with the base sources.`,
    `# Command: node --test ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/transcript/prefix-red.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL(`retained/${runs[ticket].log}`, import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`pre-fix run exit ${run.status}; wrote test/fixtures/transcript/retained/${runs[ticket].log}\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
