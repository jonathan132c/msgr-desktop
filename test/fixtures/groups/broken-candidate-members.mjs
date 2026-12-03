// TEST BUILD ONLY (MSGR-15.4-DESKTOP): the pre-fix red proof for the member guarantees, modeled on broken-candidate.mjs. As a
// module, brokenMembersModule(name) returns the COMPILED production group service (dist/main/groups.js, importing a copy of
// dist/main/groups-members.js) with exactly ONE guarantee removed (both copies written beside the originals so their relative
// imports resolve; build output, never shipped):
//   - member-check: the main-process admin re-check before a role change / removal / permission change (a non-admin's forged
//     action then reaches the relay);
//   - leave-apply: the leave's local apply of the self-removed (empty) roster (the 200 then re-applies the old roster, so this
//     account still reads as an active member and later group sends go through).
// As a script (node test/fixtures/groups/broken-candidate-members.mjs, after npm run build) it runs each candidate against the
// suite that pins it, requires the named tests to go RED (a guard test that passes against it pins nothing), runs both suites in
// production and requires them green, and writes test/fixtures/groups/retained/msgr-15-4-prefix-red.log.
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = new URL('../../../', import.meta.url);
const check = "                if (!manageRights(group, r.aci).canManage)\n                    return 'forbidden'; // THE privileged check, before any network call\n";
const apply = '{ members: group.members.filter((m) => m.aci !== r.aci) }, { ...group, members: [] });';
const candidates = Object.freeze({
  'member-check': (source) => (source.split(check).length === 4 ? source.replaceAll(check, '') : null),
  'leave-apply': (source) => (source.includes(apply) ? source.replace(apply, '{ members: group.members.filter((m) => m.aci !== r.aci) }, group);') : null),
});
const written = (name) => [new URL(`dist/main/groups-members-broken-${name}.js`, root), new URL(`dist/main/groups-broken-${name}.js`, root)];

/** The compiled service without the named guarantee; throws when the production source no longer carries it verbatim. */
export async function brokenMembersModule(name) {
  const edit = candidates[name];
  if (!edit) throw new Error(`unknown broken candidate ${name}`);
  const members = edit(await readFile(new URL('dist/main/groups-members.js', root), 'utf8'));
  if (members === null) throw new Error(`broken candidate ${name}: the production guarantee was not found verbatim`);
  const service = await readFile(new URL('dist/main/groups.js', root), 'utf8');
  if (!service.includes("from './groups-members.js';")) throw new Error('broken candidate: groups.js no longer imports groups-members.js');
  const [membersFile, serviceFile] = written(name);
  await writeFile(membersFile, members);
  await writeFile(serviceFile, service.replace("from './groups-members.js';", `from './groups-members-broken-${name}.js';`));
  return import(serviceFile.href);
}

const runs = [
  ['member-check', 'test/groups-members-capability.test.mjs', ['MSGR-15.4 AC1: a forged role change / removal / permission change by a non-admin answers forbidden in main with ZERO network calls']],
  ['leave-apply', 'test/groups-members.test.mjs', ['MSGR-15.4 AC2 regression: after an applied leave, messages.send to the group writes and fetches nothing (zero group PUT, zero outbox entry)']],
  ['', 'test/groups-members-capability.test.mjs', []], ['', 'test/groups-members.test.mjs', []]];
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cwd = fileURLToPath(root), env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const lines = ['# MSGR-15.4-DESKTOP pre-fix red proof (broken candidates), node --test --test-reporter=tap', `# Node ${process.versions.node} on ${process.platform}-${process.arch}`];
  try {
    for (const [candidate, suite, expected] of runs) {
      const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', suite], { cwd, env: { ...env, MSGR_GROUPS_BREAK: candidate },
        encoding: 'utf8', timeout: 900_000, maxBuffer: 16 * 1024 * 1024 });
      const red = [...(run.stdout ?? '').matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]);
      const label = `${candidate || 'production (no candidate)'} over ${suite}`;
      for (const name of expected) if (!red.includes(name)) throw new Error(`${label}: "${name}" stayed green, so it pins nothing`);
      if (!candidate && (run.status !== 0 || red.length !== 0)) throw new Error(`${label} is not green: ${red.join('; ')}`);
      lines.push(`## ${label}: exit ${run.status}; red: ${red.length ? red.join(' | ') : 'none'}`);
      lines.push(...(run.stdout ?? '').replaceAll(cwd, './').split('\n').filter((l) => /^(not )?ok \d+ - |^# (tests|pass|fail) /.test(l)));
    }
  } finally { for (const name of Object.keys(candidates)) for (const file of written(name)) await rm(file, { force: true }); }
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-15-4-prefix-red.log', import.meta.url), `${lines.join('\n')}\n`);
}
