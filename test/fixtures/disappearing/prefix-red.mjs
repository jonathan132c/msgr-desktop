// TEST BUILD ONLY (MSGR-14.9-DESKTOP): the pre-fix red run. Each guarantee of this ticket asserted against the BASE behavior
// (default) or the fixed one (--fixed), over the same production fixture (fixtures/disappearing/state.mjs):
//   R1 attachments: an expired message's inbox/attachment + attachment-thumb records survive the base sweep (the bare
//      search.ts pruneExpired() the base main.ts interval called) — the base keeps them "until the wipe";
//   R2 launch: the base main.ts has no launch sweep before the link flow (its prune was interval-only, first after 60 s);
//   R4 notifications: the unread badge an expired message added survives the base sweep;
//   R5 capability: the base registry has no timer channel, so no chat or default timer can be set from the UI.
// The base sources (R2, R5) are read from the worktree's HEAD commit (the base the ticket branched from), never edited.
// Writes test/fixtures/disappearing/retained/prefix-red.json (base) or fixed.json (--fixed): one {id, passed, detail} per case.
import { execFileSync } from 'node:child_process';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { ALICE, disappearingFixture } from './state.mjs';

const fixed = process.argv.includes('--fixed');
const root = new URL('../../../', import.meta.url);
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
