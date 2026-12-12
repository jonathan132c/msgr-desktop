// TEST BUILD ONLY (MSGR-6.13-DESKTOP): the broken-candidate guard proof, the pattern of fixtures/groups/broken-candidate.mjs. A guard
// test that stays green when its guard is removed pins nothing, and most of AC3's refusals ALREADY hold at the base (they were written
// for group text), so the pre-fix red run cannot show that they are pinned. Run after `npm run build`:
// `node test/fixtures/attachments/broken-candidate-msgr-6-13.mjs`. It copies the BUILT, fixed tree (dist + the test inputs) into
// ./.broken-candidate-msgr-6-13, applies exactly ONE mutation to the compiled production modules per run, runs the MSGR-6.13 send and
// receive suites there, requires every named test to go RED against its candidate (and a control run with no mutation to be green),
// and writes retained/msgr-6-13-broken-candidate.log (which named tests went red per mutation). Nothing here is part of `npm run check`.
//   M1 drops the `(doc.groupId ?? null) === verdict.group` term (messages.ts process)
//   M2 restores `trusted: false` for a group envelope (messages-policy.ts authorizeEnvelope)
//   M3 restores BOTH send refusals: messages.ts's (attachmentDestination null for a group) and attachments.ts's (before the upload)
//   M4 removes activeIn from authorizeEnvelope's group branch (the roster rule BEFORE decryption)
//   M5 removes the active-membership check from attachmentDestination (sendableGroup)
import { spawnSync } from 'node:child_process';
import { cp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.broken-candidate-msgr-6-13/`;
const suites = ['test/group-attachments-send.test.mjs', 'test/group-attachments-receive.test.mjs'];
const copied = ['dist', 'test/fixtures', 'docs', 'contracts', 'package.json', ...suites];
const policy = 'dist/main/messages-policy.js', attachments = 'dist/main/attachments.js', messages = 'dist/main/messages.js';
const sendGroup = "if (m.row.kind === 'group' && m.groupId && !recording && sendableGroup(r, m.groupId))";
const candidates = [
  { name: 'M1 drop the groupId equality term', edits: [[messages, " && (doc.groupId ?? null) === verdict.group) {", ') {']],
    red: ['MSGR-6.13 AC3 3f', 'MSGR-6.13 AC3 3g'] },
  { name: 'M2 restore trusted: false for a group envelope', edits: [[policy, "trusted: conv.requestState === 'accepted' };", 'trusted: false };']],
    red: ['MSGR-6.13 AC2 composer', 'MSGR-6.13 AC2 camera'] },
  { name: 'M3 restore both send refusals (the one before the upload and the one in the message path)', edits: [[policy, sendGroup, 'if (false)'], [attachments, 'if (ports.messages()?.attachmentRefused(chatRef) === true) {', 'if (false) {']],
    red: ['MSGR-6.13 AC1 picker: an image to the group', 'MSGR-6.13 AC1 drop: an image to the group', 'MSGR-6.13 AC1 paste: an image to the group'] },
  { name: 'M4 remove activeIn from authorizeEnvelope\'s group branch', edits: [[policy, "if (!conv || !activeIn(applied, e.groupId, aci))", 'if (!conv)']],
    red: ['MSGR-6.13 AC3 3a', 'MSGR-6.13 AC3 3b', 'MSGR-6.13 AC3 3d a member who is pending', 'MSGR-6.13 AC3 3d a member who is removed'] },
  { name: 'M5 remove the active-membership check from attachmentDestination', edits: [[policy, sendGroup, "if (m.row.kind === 'group' && m.groupId && !recording)"]],
    red: ['MSGR-6.13 regression R3/R4/R12'] },
];

const lines = [`# MSGR-6.13-DESKTOP broken-candidate guard proof: node --test --test-reporter=tap --test-name-pattern=MSGR-6.13 ${suites.join(' ')}`,
  `# Host: ${platform()}-${arch()}, node ${process.version}. Each candidate is the BUILT fixed tree with exactly one compiled-module mutation (see the header of test/fixtures/attachments/broken-candidate-msgr-6-13.mjs).`];
const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
async function run(candidate) {
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });
  try {
    for (const path of copied) { await mkdir(new URL('.', `file://${work}${path}`), { recursive: true }); await cp(`${root}${path}`, `${work}${path}`, { recursive: true }); }
    await symlink(`${root}node_modules`, `${work}node_modules`, 'dir');
    for (const [file, find, replace] of candidate?.edits ?? []) {
      const source = await readFile(`${work}${file}`, 'utf8');
      if (source.split(find).length !== 2) throw new Error(`${candidate.name}: the production snippet was not found exactly once in ${file}: ${find}`);
      await writeFile(`${work}${file}`, source.replace(find, replace));
    }
    const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-name-pattern=MSGR-6.13', ...suites], { cwd: work, env, encoding: 'utf8', timeout: 900_000, maxBuffer: 64 * 1024 * 1024 });
    const red = [...(result.stdout ?? '').matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]);
    return { result, red };
  } finally { await rm(work, { recursive: true, force: true }); }
}
const note = ({ result, red }, label) => {
  lines.push(`## ${label}: exit ${result.status}; red (${red.length}): ${red.length ? red.join(' | ') : 'none'}`);
  lines.push(...(result.stdout ?? '').replaceAll(work, '<scratch>/').replaceAll(root, '<repo>/').split('\n').filter((l) => /^(not )?ok \d+ - |^# (tests|pass|fail|skipped) /.test(l)));
};
const control = await run(null);
note(control, 'control (no mutation)');
if (control.result.status !== 0 || control.red.length !== 0) throw new Error(`the control run is not green: ${control.red.join('; ')}`);
for (const candidate of candidates) {
  const outcome = await run(candidate);
  note(outcome, candidate.name);
  for (const name of candidate.red) if (!outcome.red.some((r) => r.startsWith(name))) throw new Error(`${candidate.name}: "${name}" stayed green, so it pins nothing`);
}
await mkdir(new URL('retained/', import.meta.url), { recursive: true });
await writeFile(new URL('retained/msgr-6-13-broken-candidate.log', import.meta.url), `${lines.join('\n')}\n`);
process.stdout.write(`every candidate went red where named; wrote test/fixtures/attachments/retained/msgr-6-13-broken-candidate.log\n`);
