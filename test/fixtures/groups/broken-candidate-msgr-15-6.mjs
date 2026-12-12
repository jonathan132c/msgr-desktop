// TEST BUILD ONLY (MSGR-15.6-DESKTOP): the broken-candidate guard proofs for Add members. As a module, brokenAddModule(name) returns the
// COMPILED production member service (which composes dist/main/groups-add.js) over a copy of the add service with exactly ONE guarantee
// removed, both written beside the originals as dist/main/groups-add-broken-<name>.js / groups-members-broken-<name>.js so their relative
// imports resolve (build output, never shipped):
//   - `add-check`: the stored-roster mayAdd check at Confirm (AC2: a forged groups.addMembers by a caller who may not add must answer
//     forbidden with ZERO requests; without it the call reaches the relay's PATCH);
//   - `add-members`: the existing-member exclusion (AC1: a person already on the roster must never be PATCHed in again: `stale`, no
//     request; without it the roster would repeat an aci);
//   - `add-reread`: the Confirm-time re-read of the STORED roster, replaced by trusting what the dialog's candidates() said (AC2: a
//     revocation stored after the dialog opened must still refuse Confirm).
// As a script (node test/fixtures/groups/broken-candidate-msgr-15-6.mjs, after npm run build) it runs each candidate's suite once with
// the candidate (MSGR_GROUPS_ADD_BREAK=<name>) and once in production, requires the named test to go RED against the candidate (a
// guard test that passes against it pins nothing) and every production run to be green, and writes
// test/fixtures/groups/retained/msgr-15-6-broken-candidate.log.
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = new URL('../../../', import.meta.url);
const checkRule = /if \(!mayAdd\(found\.group, r\.aci\)\)\s*return answer\('forbidden'\);/g;
const memberRule = /if \(added\.some\(\(aci\) => group\.members\.some\(\(m\) => m\.aci === aci\)\)\)\s*return answer\('stale'\);/g;
const rosterRule = /const roster = new Set\(group\.members\.map\(\(m\) => m\.aci\)\), now = ports\.now\(\);/g;
/** [pattern, replacement] steps; each pattern must be found verbatim, exactly once. */
const removed = Object.freeze({
  'add-check': [[checkRule, '']],
  'add-members': [[memberRule, '']],
  'add-reread': [[checkRule, 'if (!(globalThis.__msgrDialogSnapshot ??= new Set()).has(ref)) return answer(\'forbidden\');'],
    [rosterRule, '(globalThis.__msgrDialogSnapshot ??= new Set()).add(ref); $&']] });
const target = (name) => new URL(`dist/main/groups-add-broken-${name}.js`, root);
const membersTarget = (name) => new URL(`dist/main/groups-members-broken-${name}.js`, root);

/**
 * The compiled MEMBER service (which composes the adder) over a copy of the compiled add service without the named guarantee, so the
 * fixture's composition is the production one; throws when the production source no longer carries the guarantee exactly once.
 */
export async function brokenAddMembersModule(name) {
  if (!Object.hasOwn(removed, name)) throw new Error(`broken candidate: unknown candidate ${name}`);
  let source = await readFile(new URL('dist/main/groups-add.js', root), 'utf8');
  for (const [pattern, replacement] of removed[name]) {
    if ((source.match(pattern) ?? []).length !== 1) throw new Error(`broken candidate ${name}: the production guarantee was not found verbatim, exactly once`);
    source = source.replace(pattern, replacement);
  }
  await writeFile(target(name), source);
  const members = await readFile(new URL('dist/main/groups-members.js', root), 'utf8');
  if ((members.match(/from '\.\/groups-add\.js'/g) ?? []).length !== 1) throw new Error(`broken candidate ${name}: the member service no longer imports the add service once`);
  await writeFile(membersTarget(name), members.replace("from './groups-add.js'", `from './groups-add-broken-${name}.js'`));
  return import(membersTarget(name).href);
}

const runs = [
  { candidate: 'add-check', suite: 'test/groups-add-capability.test.mjs',
    expected: ['MSGR-15.6 AC2: a forged groups.addMembers by a member under admins-only / a pending member answers forbidden with ZERO network calls'] },
  { candidate: 'add-members', suite: 'test/groups-add.test.mjs',
    expected: ['MSGR-15.6 AC1: existing members are disabled and never re-added; an unknown, duplicate, own or now-blocked ref refuses the call whole before any request'] },
  { candidate: 'add-reread', suite: 'test/groups-add.test.mjs',
    expected: ['MSGR-15.6 AC2: a revocation stored after the dialog opened refuses Confirm with zero requests; a server-side one answers 403 / 409 and adds nobody'] },
];
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cwd = fileURLToPath(root), env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const lines = [`# MSGR-15.6-DESKTOP broken-candidate guard proofs: node --test --test-reporter=tap <suite>`, `# Node ${process.versions.node} on ${process.platform}-${process.arch}`];
  try {
    for (const { candidate, suite, expected } of [...runs, { candidate: '', suite: 'test/groups-add.test.mjs', expected: [] }, { candidate: '', suite: 'test/groups-add-capability.test.mjs', expected: [] }]) {
      const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', suite], { cwd, env: { ...env, MSGR_GROUPS_ADD_BREAK: candidate },
        encoding: 'utf8', timeout: 900_000, maxBuffer: 32 * 1024 * 1024 });
      const red = [...(run.stdout ?? '').matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]);
      const label = `${suite} ${candidate || 'production (no candidate)'}`;
      for (const name of expected) if (!red.includes(name)) throw new Error(`${label}: "${name}" stayed green, so it pins nothing`);
      if (!candidate && (run.status !== 0 || red.length !== 0)) throw new Error(`production run is not green (${suite}): ${red.join('; ')}`);
      lines.push(`## ${label}: exit ${run.status}; red: ${red.length ? red.join(' | ') : 'none'}`);
      lines.push(...(run.stdout ?? '').replaceAll(cwd, './').split('\n').filter((l) => /^(not )?ok \d+ - |^# (tests|pass|fail) /.test(l)));
    }
  } finally { for (const { candidate } of runs) { await rm(target(candidate), { force: true }); await rm(membersTarget(candidate), { force: true }); } }
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-15-6-broken-candidate.log', import.meta.url), `${lines.join('\n')}\n`);
}
