// TEST BUILD ONLY (MSGR-14.9-DESKTOP): the pre-fix red run. Each guarantee of this ticket asserted against the BASE behavior
// (default) or the fixed one (--fixed), over the same production fixture (fixtures/disappearing/state.mjs):
//   R1 attachments: an expired message's inbox/attachment + attachment-thumb records survive the base sweep (the bare
//      search.ts pruneExpired() the base main.ts interval called) — the base keeps them "until the wipe";
//   R2 launch: the base main.ts has no launch sweep before the link flow (its prune was interval-only, first after 60 s);
//   R4 notifications: the unread badge an expired message added survives the base sweep;
//   R5 capability: the base registry has no timer channel, so no chat or default timer can be set from the UI.
// The base sources (R2, R5) are read from the worktree's HEAD commit (the base the ticket branched from), never edited.
// Writes test/fixtures/disappearing/retained/prefix-red.json (base) or fixed.json (--fixed): one {id, passed, detail} per case.
//
// MSGR-11.109-DESKTOP (the seven timer nits): `node test/fixtures/disappearing/prefix-red.mjs MSGR-11.109 <base-commit>` exports
// the base tree (git archive) into ./.prefix-red inside this checkout, overlays ONLY this ticket's three suites (no production
// file), builds it with the base sources, runs them there and writes retained/prefix-red-msgr-11-109.log (the command, the
// base, the host and the node:test output, absolute paths redacted), then removes ./.prefix-red; `... MSGR-11.109 --fixed`
// runs the same suites in this checkout (after `npm run build`) and writes retained/fixed-msgr-11-109.log. Neither is part of
// `npm run check`; the logs are retained once.
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, readFile, writeFile, mkdir, rm, symlink } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const fixed = process.argv.includes('--fixed');
const root = new URL('../../../', import.meta.url);

if (process.argv[2] === 'MSGR-11.109') {
  const repo = fileURLToPath(root), work = `${repo}.prefix-red/`, base = process.argv[3];
  if (!fixed && !/^[0-9a-f]{7,40}$/.test(base ?? '')) {
    process.stderr.write('usage: node test/fixtures/disappearing/prefix-red.mjs MSGR-11.109 <base-commit> | --fixed\n'); process.exit(2);
  }
  const suites = ['test/reactions-capability.test.mjs', 'test/disappearing-capability.test.mjs', 'test/disappearing-ui.test.mjs'];
  const cwd = fixed ? repo : work;
  await rm(work, { recursive: true, force: true });
  try {
    if (!fixed) {
      await mkdir(work, { recursive: true });
      execFileSync('git', ['archive', '--format=tar', '-o', `${work}base.tar`, base], { cwd: repo });
      execFileSync('tar', ['-xf', `${work}base.tar`, '-C', work]);
      await rm(`${work}base.tar`);
      await symlink(`${repo}node_modules`, `${work}node_modules`, 'dir');
      for (const file of suites) await cp(`${repo}${file}`, `${work}${file}`);
      const build = spawnSync('npm', ['run', 'build'], { cwd, encoding: 'utf8' });
      if (build.status !== 0) throw new Error(`base build failed:\n${build.stdout}${build.stderr}`);
    }
    const run = spawnSync(process.execPath, ['--test', ...suites], { cwd, encoding: 'utf8', timeout: 900_000 });
    const redact = (s) => s.split(work).join('<base>/').split(repo).join('<repo>/');
    const header = [`# MSGR-11.109-DESKTOP ${fixed ? 'fixed' : 'pre-fix red'} run (fix-cause rubric: the signal before the diff).`,
      fixed ? '# This checkout with the fix, built by `npm run build` first.'
        : `# Base: ${base} (git archive), overlaid with ONLY these test files: ${suites.join(', ')}; built with the base sources.`,
      `# Command: node --test ${suites.join(' ')}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
      `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/disappearing/prefix-red.mjs.`, ''];
    const name = fixed ? 'fixed-msgr-11-109.log' : 'prefix-red-msgr-11-109.log';
    await mkdir(new URL('retained/', import.meta.url), { recursive: true });
    await writeFile(new URL(`retained/${name}`, import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
    process.stdout.write(`${fixed ? 'fixed' : 'pre-fix'} run exit ${run.status}; wrote test/fixtures/disappearing/retained/${name}\n`);
    // The base run is expected red, the fixed run green.
    process.exitCode = (run.status === 0) === fixed ? 0 : 1;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
} else {
  const { ALICE, disappearingFixture } = await import('./state.mjs');
  const base = (path) => execFileSync('git', ['show', `HEAD:${path}`], { cwd: root, encoding: 'utf8' });
  const source = async (path) => (fixed ? readFile(new URL(path, root), 'utf8') : base(path));
  const results = [];
  const record = (id, passed, detail) => { results.push({ id, passed, detail }); };

  const d = await disappearingFixture();
  try {
    const T0 = d.f.h.clock.now;
    await d.fromAlice(d.textDoc(T0, 'prefix-red expiring', { expireTimerSeconds: 60 }));
    const ref = (await d.f.transcript(ALICE))[0].messageRef;
    await d.attach(ref, 'prefix-red');
    d.f.h.clock.now += 61_000;
    // The base sweep is search.pruneExpired() (main.ts's 60 s interval); the fixed one is the disappearing scheduler's.
    if (fixed) await d.service.sweepNow(); else await d.f.h.search.pruneExpired();
    await d.f.settled('swept');
    const records = d.records(ref);
    record('R1 attachment pointer + thumbnail purged with the expired message', records.every((r) => r === null), JSON.stringify(records.map((r) => (r === null ? null : r === undefined ? 'missing' : 'present'))));
    const unread = (await d.row(ALICE)).unreadCount;
    record('R4 the expired message no longer counts as unread', unread === 0, `unreadCount ${unread}`);
  } finally { await d.cleanup(); }

  const main = await source('src/main/main.ts');
  const compose = main.slice(main.indexOf('export async function composeLink'), main.indexOf('// Unlinking (MSGR-12.9-DESKTOP)'));
  const swept = compose.indexOf('sweepNow()'), flow = compose.indexOf('link = createLinkFlow(');
  record('R2 a launch sweep runs before the link flow (before display)', swept >= 0 && swept < flow, `sweep at ${swept}, link flow at ${flow}`);
  const security = await source('src/main/security.ts');
  record('R5 the timer capabilities exist', ['chats.timer', 'chats.setTimer', 'settings.setDefaultTimer'].every((c) => security.includes(`'${c}'`)),
    ['chats.timer', 'chats.setTimer', 'settings.setDefaultTimer'].filter((c) => !security.includes(`'${c}'`)).join(', ') || 'all present');

  const out = new URL(`retained/${fixed ? 'fixed' : 'prefix-red'}.json`, import.meta.url);
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(out, `${JSON.stringify({ ticket: 'MSGR-14.9-DESKTOP', run: fixed ? 'fixed' : 'base', results }, null, 2)}\n`);
  for (const r of results) process.stdout.write(`${r.passed ? 'ok' : 'RED'}  ${r.id}: ${r.detail}\n`);
  // The base run is expected red on EVERY case (each guarantee pins something), the fixed run green on every case.
  process.exitCode = results.every((r) => r.passed === fixed) ? 0 : 1;
}
