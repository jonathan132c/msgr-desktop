// TEST BUILD ONLY (MSGR-15.4-DESKTOP): the broken-candidate guard proof for AC1 ("admin-only member / permission actions are
// rejected for a non-admin even through forged IPC"). As a module, brokenMembersModule() returns the COMPILED production member
// service (dist/main/groups-members.js) with exactly ONE guarantee removed: the three stored-roster admin re-checks before any
// network call (setRole / remove / setPermission), written beside it as dist/main/groups-members-broken-member-check.js so its
// relative imports resolve (build output, never shipped). As a script (node test/fixtures/groups/broken-candidate-msgr-15-4.mjs,
// after npm run build) it runs test/groups-members-capability.test.mjs once with that candidate (MSGR_GROUPS_BREAK=member-check)
// and once in production, requires the named forged-IPC test to go RED against the candidate (a guard test that passes against
// it pins nothing) and the production run to be green, and writes test/fixtures/groups/retained/msgr-15-4-broken-candidate.log.
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = new URL('../../../', import.meta.url);
const check = /if \(!isAdmin\(group, r\.aci\)\)\s*return 'forbidden';/g;
const target = new URL('dist/main/groups-members-broken-member-check.js', root);

/** The compiled member service without the named guarantee; throws when the production source no longer carries it 3 times. */
export async function brokenMembersModule() {
  const source = await readFile(new URL('dist/main/groups-members.js', root), 'utf8');
  if ((source.match(check) ?? []).length !== 3) throw new Error('broken candidate: the three production admin re-checks were not found verbatim');
  await writeFile(target, source.replace(check, ''));
  return import(target.href);
}

const suite = 'test/groups-members-capability.test.mjs';
const expected = ['MSGR-15.4 AC1: a forged setRole / remove / setPermission by a member answers forbidden in main with ZERO network calls and changes nothing'];
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cwd = fileURLToPath(root), env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const lines = [`# MSGR-15.4-DESKTOP broken-candidate guard proof: node --test --test-reporter=tap ${suite}`, `# Node ${process.versions.node} on ${process.platform}-${process.arch}`];
  try {
    for (const candidate of ['member-check', '']) {
      const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', suite], { cwd, env: { ...env, MSGR_GROUPS_BREAK: candidate },
        encoding: 'utf8', timeout: 600_000, maxBuffer: 16 * 1024 * 1024 });
      const red = [...(run.stdout ?? '').matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]);
      const label = candidate || 'production (no candidate)';
      if (candidate) for (const name of expected) if (!red.includes(name)) throw new Error(`${label}: "${name}" stayed green, so it pins nothing`);
      if (!candidate && (run.status !== 0 || red.length !== 0)) throw new Error(`production run is not green: ${red.join('; ')}`);
      lines.push(`## ${label}: exit ${run.status}; red: ${red.length ? red.join(' | ') : 'none'}`);
      lines.push(...(run.stdout ?? '').replaceAll(cwd, './').split('\n').filter((l) => /^(not )?ok \d+ - |^# (tests|pass|fail) /.test(l)));
    }
  } finally { await rm(target, { force: true }); }
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-15-4-broken-candidate.log', import.meta.url), `${lines.join('\n')}\n`);
}
