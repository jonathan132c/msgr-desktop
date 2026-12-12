// TEST BUILD ONLY (MSGR-11.240-DESKTOP nit 5): the retained BROKEN-CANDIDATE proof that test/accent-fade.test.mjs 'MSGR-11.240 N5' guards
// what it names. A prefix-red run cannot show it: the defect (AC4 exempted a story-compose.css fill by its variable NAME, before resolving
// it) lives in the TEST, so overlaying the new test onto the base carries the fix along. Instead `node
// test/fixtures/tokens/broken-candidate-msgr-11-240.mjs <base-commit>` exports the base tree (git archive) into ./.broken-candidate, overlays
// the NEW test/accent-fade.test.mjs, puts the pre-fix by-name predicate back by an exact literal replacement (throwing when its marker
// is missing, so this proof can never silently become a no-op), runs the file there (sources only, nothing built) and writes
// retained/msgr-11-240-broken-candidate.log ONLY when 'MSGR-11.240 N5' FAILS and every 'MSGR-27.16' test PASSES; then removes the copy.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url)), work = `${root}.broken-candidate/`;
const base = process.argv[2], file = 'test/accent-fade.test.mjs';
if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) { process.stderr.write('usage: node test/fixtures/tokens/broken-candidate-msgr-11-240.mjs <base-commit>\n'); process.exit(2); }
/** The resolve-first exemption's value check; without it the exemption is the pre-fix by-name predicate. */
const marker = ' && wireHexes.includes(norm(value).toUpperCase());';

await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
try {
  execFileSync('git', ['archive', '--format=tar', '-o', `${work}base.tar`, base], { cwd: root });
  execFileSync('tar', ['-xf', `${work}base.tar`, '-C', work]);
  await rm(`${work}base.tar`);
  await symlink(`${root}node_modules`, `${work}node_modules`, 'dir');
  const source = await readFile(`${root}${file}`, 'utf8');
  if (!source.includes(marker)) throw new Error(`broken candidate: the marker is missing from ${file}`);
  await writeFile(`${work}${file}`, source.replace(marker, ';'));
  const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', file], { cwd: work, encoding: 'utf8', timeout: 300_000, maxBuffer: 64 * 1024 * 1024 });
  const results = [...run.stdout.matchAll(/^(not ok|ok) \d+ - (.+?)(?: # .*)?$/gm)].map((m) => ({ ok: m[1] === 'ok', name: m[2] }));
  const n5 = results.filter((r) => r.name.startsWith('MSGR-11.240 N5')), old = results.filter((r) => r.name.startsWith('MSGR-27.16'));
  if (n5.length !== 1 || n5[0].ok) throw new Error('not a proof: MSGR-11.240 N5 did not fail on the broken candidate');
  if (old.length === 0 || old.some((r) => !r.ok)) throw new Error(`not a proof: every MSGR-27.16 test must pass on the broken candidate (${old.filter((r) => !r.ok).map((r) => r.name).join('; ')})`);
  const redact = (s) => s.split(work).join('<candidate>/').split(root).join('<repo>/');
  const header = ['# MSGR-11.240-DESKTOP nit 5 broken-candidate run (fix-cause rubric: the signal the guard must produce).',
    `# Candidate: ${base} (git archive) with the NEW ${file} and the resolve-first exemption's value check removed (the pre-fix by-name predicate); sources only, nothing built.`,
    `# Receipt rule: written only because 'MSGR-11.240 N5' failed AND all ${old.length} 'MSGR-27.16' tests passed on it.`,
    `# Command: node --test --test-reporter=tap ${file}   (exit ${run.status}${run.signal ? `, signal ${run.signal}` : ''})`,
    `# Host: ${platform()}-${arch()}, node ${process.version}. Absolute paths redacted. Written by test/fixtures/tokens/broken-candidate-msgr-11-240.mjs.`, ''];
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-11-240-broken-candidate.log', import.meta.url), `${header.join('\n')}${redact(run.stdout)}${redact(run.stderr)}`);
  process.stdout.write(`broken candidate exit ${run.status}; wrote test/fixtures/tokens/retained/msgr-11-240-broken-candidate.log\n`);
} finally {
  await rm(work, { recursive: true, force: true });
}
