// TEST BUILD ONLY (MSGR-15.3-DESKTOP): the broken-candidate guard proof for AC2 ("unauthorized requests fail at the privileged /
// protocol boundary, not only by hidden buttons"). As a module, brokenModule('edit-check') returns the COMPILED production group
// service (dist/main/groups.js) with exactly ONE guarantee removed: the main-process editInfo re-check before any network call
// (written beside it as dist/main/groups-broken-edit-check.js, so its relative imports resolve; build output, never shipped).
// As a script (node test/fixtures/groups/broken-candidate.mjs, after npm run build) it runs test/groups-capability.test.mjs once
// with that candidate (MSGR_GROUPS_BREAK) and once in production, requires the named AC2 test to go RED against the candidate
// (a guard test that passes against it pins nothing) and the production run to be green, and writes
// test/fixtures/groups/retained/msgr-15-3-broken-candidate.log.
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = new URL('../../../', import.meta.url);
const check = "        if (!editRights(group, r.aci).canEdit)\n            return 'forbidden';\n";

/** The compiled service without the named guarantee; throws when the production source no longer carries it verbatim. */
export async function brokenModule(name) {
  if (name !== 'edit-check') throw new Error(`unknown broken candidate ${name}`);
  const source = await readFile(new URL('dist/main/groups.js', root), 'utf8');
  if (!source.includes(check)) throw new Error('broken candidate: the production editInfo re-check was not found verbatim');
  const target = new URL('dist/main/groups-broken-edit-check.js', root);
  await writeFile(target, source.replace(check, ''));
  return import(target.href);
}

const suite = 'test/groups-capability.test.mjs';
const expected = ['MSGR-15.3 AC2: a forged groups.edit by a member when editInfo is admins answers forbidden in main with ZERO network calls'];
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cwd = fileURLToPath(root), env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const lines = [`# MSGR-15.3-DESKTOP broken-candidate guard proof: node --test --test-reporter=tap ${suite}`, `# Node ${process.versions.node} on ${process.platform}-${process.arch}`];
  try {
    for (const candidate of ['edit-check', '']) {
      const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', suite], { cwd, env: { ...env, MSGR_GROUPS_BREAK: candidate },
        encoding: 'utf8', timeout: 600_000, maxBuffer: 16 * 1024 * 1024 });
      const red = [...(run.stdout ?? '').matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]);
      const label = candidate || 'production (no candidate)';
      if (candidate) for (const name of expected) if (!red.includes(name)) throw new Error(`${label}: "${name}" stayed green, so it pins nothing`);
      if (!candidate && (run.status !== 0 || red.length !== 0)) throw new Error(`production run is not green: ${red.join('; ')}`);
      lines.push(`## ${label}: exit ${run.status}; red: ${red.length ? red.join(' | ') : 'none'}`);
      lines.push(...(run.stdout ?? '').replaceAll(cwd, './').split('\n').filter((l) => /^(not )?ok \d+ - |^# (tests|pass|fail) /.test(l)));
    }
  } finally { await rm(new URL('dist/main/groups-broken-edit-check.js', root), { force: true }); }
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-15-3-broken-candidate.log', import.meta.url), `${lines.join('\n')}\n`);
}
