// TEST BUILD ONLY (MSGR-33.8-DESKTOP): the broken-candidate guard proof for AC2. AC2 (a desktop profile edit never sends flagsCiphertext)
// already holds before the change, so its test cannot be red pre-fix; a test that passes against the very defect it guards pins nothing,
// so this script supplies the red: after `npm run build` it rewrites the COMPILED production relay client (dist/main/profile-edit-ports.js)
// so the PUT /v1/profile body also carries a flagsCiphertext, runs the AC2 test against that candidate (it MUST go red), restores the
// compiled file byte for byte (always, in a finally), then runs the same suite against production (it MUST be green), and writes
// test/fixtures/screenshot-dot/retained/msgr-33-8-broken-candidate.log. Nothing here is part of `npm run check`.
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = new URL('../../../', import.meta.url), cwd = fileURLToPath(root);
const compiled = new URL('dist/main/profile-edit-ports.js', root), suite = 'test/profile-edit.test.mjs';
const guarded = ['MSGR-33.8 AC2: a profile edit saved on desktop sends a PUT /v1/profile body with no flagsCiphertext key, for every picture choice, and the phone\'s flag survives it'];
const needle = '...(write.avatarKey === null ? {} : { avatarKey: write.avatarKey }) });';
const env = { ...process.env };
delete env.NODE_TEST_CONTEXT;
const run = () => spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-name-pattern=MSGR-33.8', suite], { cwd, env, encoding: 'utf8', timeout: 900_000, maxBuffer: 32 * 1024 * 1024 });
const summary = (r) => (r.stdout ?? '').replaceAll(cwd, './').split('\n').filter((l) => /^(not )?ok \d+ - |^# (tests|pass|fail) /.test(l));

const original = await readFile(compiled, 'utf8');
if (original.split(needle).length !== 2) throw new Error('the production PUT body was not found verbatim, exactly once (run npm run build first)');
const lines = ['# MSGR-33.8-DESKTOP broken-candidate guard proof (AC2): node --test --test-reporter=tap --test-name-pattern=MSGR-33.8 ' + suite,
  `# Node ${process.versions.node} on ${process.platform}-${process.arch}`];
try {
  await writeFile(compiled, original.replace(needle, `...(write.avatarKey === null ? {} : { avatarKey: write.avatarKey }), flagsCiphertext: 'AAAA' });`));
  const broken = run();
  const red = [...(broken.stdout ?? '').matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]);
  for (const name of guarded) if (!red.includes(name)) throw new Error(`"${name}" stayed green against the broken candidate, so it pins nothing`);
  lines.push(`## candidate (the PUT body carries flagsCiphertext): exit ${broken.status}; red: ${red.join(' | ')}`, ...summary(broken));
} finally { await writeFile(compiled, original); }
const production = run();
const redProduction = [...(production.stdout ?? '').matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]);
if (production.status !== 0 || redProduction.length !== 0) throw new Error(`production run is not green: ${redProduction.join('; ')}`);
lines.push(`## production (no candidate): exit ${production.status}; red: none`, ...summary(production));
await mkdir(new URL('retained/', import.meta.url), { recursive: true });
await writeFile(new URL('retained/msgr-33-8-broken-candidate.log', import.meta.url), `${lines.join('\n')}\n`);
process.stdout.write('wrote test/fixtures/screenshot-dot/retained/msgr-33-8-broken-candidate.log\n');
