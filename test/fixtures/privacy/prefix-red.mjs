// TEST BUILD ONLY (MSGR-16.1-DESKTOP): the pre-fix red run. Each guarantee of this ticket asserted against the BASE (default)
// or the fixed tree (--fixed), over the same production fixture (fixtures/privacy/state.mjs):
//   R1 capability: the base registry and preload have no privacy channel, so no toggle can be changed from this computer;
//   R2 wire: the base codec knows no numberPrivacySync, so a number setting change can neither leave nor be applied;
//   R3 screen: the base renderer has no Settings > Privacy section and no privacy.js;
//   R4 behavior (no transient disclosure): with read receipts on from the phone, the user turns them OFF here and the chat is
//      read right after: the base handler table (no privacy boundary: the call is refused) lets the read receipt leave, the
//      fixed one sends none.
// The base sources (R1-R3) are read from the worktree's HEAD commit (the base the ticket branched from), never edited.
// Writes test/fixtures/privacy/retained/prefix-red.json (base) or fixed.json (--fixed): one {id, passed, detail} per case.
import { execFileSync } from 'node:child_process';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { ALICE, alice, phone, privacyFixture, textDoc } from './state.mjs';

const fixed = process.argv.includes('--fixed');
const root = new URL('../../../', import.meta.url);
const base = (path) => { try { return execFileSync('git', ['show', `HEAD:${path}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; } };
const source = async (path) => (fixed ? readFile(new URL(path, root), 'utf8').catch(() => '') : base(path));
const results = [];
const record = (id, passed, detail) => { results.push({ id, passed, detail }); };

const security = await source('src/main/security.ts'), preload = await source('src/preload/preload.cjs');
const missing = ['privacy.status', 'privacy.set'].filter((c) => !security.includes(`'${c}'`) || !preload.includes(`'${c}'`));
record('R1 the privacy capabilities exist in the registry and the preload', missing.length === 0, missing.join(', ') || 'all present');
const codec = await source('src/main/account-sync-codec.ts');
record('R2 the codec decodes and encodes numberPrivacySync', /numberPrivacySync: \(v\) =>/.test(codec), /numberPrivacySync/.test(codec) ? 'present' : 'no numberPrivacySync kind');
const html = await source('src/renderer/index.html'), script = await source('src/renderer/privacy.js');
record('R3 the Privacy section and its script ship', html.includes('id="privacy"') && html.includes('./privacy.js') && script.length > 0,
  `section ${html.includes('id="privacy"')}, script tag ${html.includes('./privacy.js')}, script ${script.length > 0}`);

const p = await privacyFixture({ withPrivacy: fixed });
try {
  const f = p.f, a1 = f.device(alice, 1);
  await f.h.phoneSends([phone.privacy(f.h.clock.now - 1, { readReceipts: true })]); await p.settled('on from the phone');
  await f.pairWith(a1);
  await f.deliver([await f.frame(a1, textDoc(f.h.clock.now - 60_000, 'prefix-red read right after turning receipts off'))]);
  await f.reads(a1);
  const off = await p.set('readReceipts', 'off').then((r) => `done ${r.done}`, () => 'refused');
  await f.call('messages.read', { chatRef: await f.ref(ALICE) }); await p.settled('read');
  const receipts = (await f.reads(a1)).map((d) => JSON.parse(d.text)).filter((d) => d.kind === 'receipt' && d.type === 'read');
  record('R4 turned off here, then read: no read receipt leaves', receipts.length === 0, `privacy.set ${off}; read receipts at the peer: ${receipts.length}`);
} finally { await p.cleanup(); }

const out = new URL(`retained/${fixed ? 'fixed' : 'prefix-red'}.json`, import.meta.url);
await mkdir(new URL('retained/', import.meta.url), { recursive: true });
await writeFile(out, `${JSON.stringify({ ticket: 'MSGR-16.1-DESKTOP', run: fixed ? 'fixed' : 'base', results }, null, 2)}\n`);
for (const r of results) process.stdout.write(`${r.passed ? 'ok' : 'RED'}  ${r.id}: ${r.detail}\n`);
// The base run is expected red on EVERY case (each guarantee pins something), the fixed run green on every case.
process.exitCode = results.every((r) => r.passed === fixed) ? 0 : 1;
