// TEST BUILD ONLY (MSGR-15.5-DESKTOP): the broken-candidate guard proofs for invite links. As a module, brokenInviteModules(kind) returns the
// COMPILED production invite / joiner service (dist/main/groups-invite.js / groups-join.js) with exactly ONE guarantee removed, written beside
// it as dist/main/groups-*-broken-<kind>.js so its relative imports resolve (build output, never shipped):
//   approve-check  groups-invite.js approve(): the stored-roster admin re-check removed (any member could approve a pending joiner)
//   join-verify    groups-join.js: the relay record's "this account is no longer pending" check is skipped (a key is applied while still pending)
//   join-404       groups-join.js: a join the relay answered `expired` (404 / 410) is taken as `joined`
//   join-state     groups-join.js: the sealed-state authentication check is skipped (a key that opens nothing is applied)
//   apply-guard    groups-join.js: the apply-once guard is dropped (an already held group is rewritten by a replayed key)
// As a script (node test/fixtures/groups/broken-candidate-msgr-15-5.mjs, after npm run build) it runs each named suite once per candidate
// (MSGR_GROUPS_BREAK=<kind>) and once in production, requires the named guard test to go RED against its candidate (a guard test that passes
// against it pins nothing) and the production run to be green, and writes test/fixtures/groups/retained/msgr-15-5-broken-candidate.log.
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = new URL('../../../', import.meta.url);
const mutations = {
  'approve-check': { file: 'groups-invite', slot: 'invites', find: /(approve\(ref, memberRef\) \{[\s\S]*?)if \(!kit\.isAdmin\(group, r\.aci\)\)\s*return 'forbidden';/, replace: '$1' },
  'join-verify': { file: 'groups-join', slot: 'joins', find: /if \(!mine \|\| mine\.role === 'pending'\)\s*return;/, replace: 'if (!mine) return;' },
  'join-404': { file: 'groups-join', slot: 'joins', find: /if \(answer\.state !== 'joined'\)\s*return answer\.state;/, replace: "if (answer.state === 'expired') return 'joined'; if (answer.state !== 'joined') return answer.state;" },
  'join-state': { file: 'groups-join', slot: 'joins', find: /openGroupState\(record\.stateCiphertext, key\)/, replace: "({ name: 'forged', description: '', timerSeconds: 0, avatarAttachmentId: null })" },
  'apply-guard': { file: 'groups-join', slot: 'joins', find: /if \(applied\.groups\.some\(\(g\) => g\.groupId === record\.id\)\)\s*return false;/, replace: '' },
};
const targets = Object.entries(mutations).map(([kind, m]) => [kind, new URL(`dist/main/${m.file}-broken-${kind}.js`, root)]);

/** The compiled service without the named guarantee; throws when the production source no longer carries it verbatim. */
export async function brokenInviteModules(kind) {
  const m = mutations[kind];
  if (!m) throw new Error(`broken candidate: unknown ${kind}`);
  const source = await readFile(new URL(`dist/main/${m.file}.js`, root), 'utf8');
  if (!m.find.test(source)) throw new Error(`broken candidate ${kind}: the production guarantee was not found verbatim`);
  const target = new URL(`dist/main/${m.file}-broken-${kind}.js`, root);
  await writeFile(target, source.replace(m.find, m.replace));
  return { [m.slot]: await import(target.href) };
}

const runs = [
  ['approve-check', 'test/groups-invite.test.mjs', ['MSGR-15.5 R-a: a forged approve / refuse / link change / approval switch by a member answers forbidden with ZERO requests']],
  ['join-verify', 'test/groups-join.test.mjs', ['MSGR-15.5 a key before approval applies nothing: a record that still lists this account as pending, and a GET 403, keep the journal and expose no group']],
  ['join-404', 'test/groups-join.test.mjs', ['MSGR-15.5 a reset link fails as expired and stores nothing']],
  ['join-state', 'test/groups-join.test.mjs', ['MSGR-15.5 R-d: a key that does not open the group state is dropped, and so is one from a sender who is not an active member']],
  ['apply-guard', 'test/groups-invite-convergence.test.mjs', ['MSGR-15.5 a replayed groupKey applies the group once: the same envelope, the same key under a new guid, and a group the phone already synced']],
];
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cwd = fileURLToPath(root), env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const lines = ['# MSGR-15.5-DESKTOP broken-candidate guard proofs: node --test --test-reporter=tap <suite> per candidate', `# Node ${process.versions.node} on ${process.platform}-${process.arch}`];
  try {
    for (const [candidate, suite, expected] of [...runs, ['', 'test/groups-invite.test.mjs', []], ['', 'test/groups-join.test.mjs', []], ['', 'test/groups-invite-convergence.test.mjs', []]]) {
      const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', suite], { cwd, env: { ...env, MSGR_GROUPS_BREAK: candidate }, encoding: 'utf8', timeout: 600_000, maxBuffer: 16 * 1024 * 1024 });
      const red = [...(run.stdout ?? '').matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]);
      const label = `${candidate || 'production (no candidate)'} / ${suite}`;
      for (const name of expected) if (!red.includes(name)) throw new Error(`${label}: "${name}" stayed green, so it pins nothing`);
      if (!candidate && (run.status !== 0 || red.length !== 0)) throw new Error(`production run is not green: ${red.join('; ')}`);
      lines.push(`## ${label}: exit ${run.status}; red: ${red.length ? red.join(' | ') : 'none'}`);
      lines.push(...(run.stdout ?? '').replaceAll(cwd, './').split('\n').filter((l) => /^(not )?ok \d+ - |^# (tests|pass|fail) /.test(l)));
    }
  } finally { for (const [, target] of targets) await rm(target, { force: true }); }
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-15-5-broken-candidate.log', import.meta.url), `${lines.join('\n')}\n`);
}
