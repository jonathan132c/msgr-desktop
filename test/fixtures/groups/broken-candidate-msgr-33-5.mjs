// TEST BUILD ONLY (MSGR-33.5-DESKTOP): the broken-candidate guard proofs for the disband service. As a module, brokenDisbandModule(name)
// returns the COMPILED production service (dist/main/group-disband-send.js) with exactly ONE guarantee removed, written beside it as
// dist/main/group-disband-send-broken-<name>.js so its relative imports resolve (build output, never shipped):
//   - `disband-check`: the stored-roster admin re-check before any network call (AC1: a forged groups.disband by a member must answer
//     forbidden with ZERO requests; without it the member's call reaches the relay's DELETE);
//   - `disband-own`: the own-device lane (AC3: this account's other devices must get the document, the sending device excluded).
// As a script (node test/fixtures/groups/broken-candidate-msgr-33-5.mjs, after npm run build) it runs each candidate's suite once with
// the candidate (MSGR_GROUPS_BREAK=<name>) and once in production, requires the named test to go RED against the candidate (a guard
// test that passes against it pins nothing) and every production run to be green, and writes
// test/fixtures/groups/retained/msgr-33-5-broken-candidate.log.
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = new URL('../../../', import.meta.url);
const removed = Object.freeze({
  'disband-check': /if \(!group\.members\.some\(\(m\) => m\.aci === r\.ctx\.aci && m\.role === 'admin'\)\)\s*return 'forbidden';/g,
  'disband-own': /if \(own\.length > 0\)/g });
const target = (name) => new URL(`dist/main/group-disband-send-broken-${name}.js`, root);

/** The compiled disband service without the named guarantee; throws when the production source no longer carries it exactly once. */
export async function brokenDisbandModule(name) {
  if (!Object.hasOwn(removed, name)) throw new Error(`broken candidate: unknown candidate ${name}`);
  const source = await readFile(new URL('dist/main/group-disband-send.js', root), 'utf8');
  if ((source.match(removed[name]) ?? []).length !== 1) throw new Error(`broken candidate ${name}: the production guarantee was not found verbatim, exactly once`);
  await writeFile(target(name), source.replace(removed[name], name === 'disband-own' ? 'if (false)' : ''));
  return import(target(name).href);
}

const runs = [
  { candidate: 'disband-check', suite: 'test/group-disband-capability.test.mjs',
    expected: ['MSGR-33.5 AC1: a forged groups.disband by a member (and a pending member) answers forbidden in main with ZERO network calls and changes nothing'] },
  { candidate: 'disband-own', suite: 'test/group-disband-send.test.mjs',
    expected: ['MSGR-33.5 AC3: every other own device gets the document too (a second one learned from the relay 409) and the sending device never does'] },
];
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cwd = fileURLToPath(root), env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const lines = [`# MSGR-33.5-DESKTOP broken-candidate guard proofs: node --test --test-reporter=tap <suite>`, `# Node ${process.versions.node} on ${process.platform}-${process.arch}`];
  try {
    for (const { candidate, suite, expected } of [...runs, ...runs.map((r) => ({ ...r, candidate: '', expected: [] }))]) {
      const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', suite], { cwd, env: { ...env, MSGR_GROUPS_BREAK: candidate },
        encoding: 'utf8', timeout: 900_000, maxBuffer: 32 * 1024 * 1024 });
      const red = [...(run.stdout ?? '').matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]);
      const label = `${suite} ${candidate || 'production (no candidate)'}`;
      for (const name of expected) if (!red.includes(name)) throw new Error(`${label}: "${name}" stayed green, so it pins nothing`);
      if (!candidate && (run.status !== 0 || red.length !== 0)) throw new Error(`production run is not green (${suite}): ${red.join('; ')}`);
      lines.push(`## ${label}: exit ${run.status}; red: ${red.length ? red.join(' | ') : 'none'}`);
      lines.push(...(run.stdout ?? '').replaceAll(cwd, './').split('\n').filter((l) => /^(not )?ok \d+ - |^# (tests|pass|fail) /.test(l)));
    }
  } finally { for (const { candidate } of runs) await rm(target(candidate), { force: true }); }
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-33-5-broken-candidate.log', import.meta.url), `${lines.join('\n')}\n`);
}
