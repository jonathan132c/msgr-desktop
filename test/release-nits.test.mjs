// MSGR-11.295-DESKTOP (review nits of MSGR-16.14-DESKTOP): scripts/release-check.mjs and .github/workflows/release.yml.
//   N1  nit 1 DECLINED: the native-module port re-derives the checkout's prebuild; the decline is a source comment at the port, the port line is unchanged.
//   N2  nit 2 DECLINED: the signed-evidence step stays as it is; the decline is a comment right above it.
//   N3  nit 3 FIXED: the publish job's checkout does not persist its write-scoped token.
//   N4  nit 4 FIXED: the OS verification tools run under a bounded timeout, are killed on expiry (even with a grandchild holding stdio) and read `failed`.
//   R1-R4 regressions that hold before and after: a failing tool, a missing tool, all tools passing, a foreign host.
// The N4 / R tests drive the REAL systemCheckPorts.verify over fake OS tools placed first on PATH (POSIX sh; the host's own target, so darwin and linux hosts;
// a Windows host would need .cmd fakes and is skipped with a named reason). Every N4 test carries a node:test timeout so an unbounded tool fails red, not hangs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { importScript, subjectPath } from './fixtures/release/subject.mjs';

const { systemCheckPorts, verifySteps, verifyStepTimeoutMs } = await importScript('release-check.mjs');
const { installerTargets } = await importScript('installer.mjs');
const host = `${process.platform}-${process.arch}`;
const skip = process.platform === 'win32' ? 'a Windows host needs .cmd fake tools (named gap)' : !Object.hasOwn(installerTargets, host) ? `${host} is not an installer target` : false;
const tools = skip ? [] : verifySteps(host, 'A').map((step) => step[0]);
const bounded = { timeout: 15_000, skip };
const artifact = '/nonexistent/artifact';
const exists = (path) => stat(path).then(() => true, () => false);

/** Puts fake OS tools first on PATH (restored after the test); `bodies` maps a tool to its sh body, the others exit 0. Returns the scratch dir. */
async function fakeTools(t, bodies = {}, { emptyPath = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'msgr-11-295-'));
  const before = process.env.PATH;
  t.after(async () => { process.env.PATH = before; await rm(dir, { recursive: true, force: true }); });
  if (!emptyPath) {
    for (const tool of tools) {
      await writeFile(join(dir, tool), `#!/bin/sh\n${bodies[tool] ?? 'exit 0'}\n`);
      await chmod(join(dir, tool), 0o755);
    }
  }
  process.env.PATH = emptyPath ? dir : `${dir}:${before}`;
  return dir;
}
/** Kills a recorded pid after the test (an orphan the fake started), whatever the outcome. */
const reapAfter = (t, pidFile) => t.after(async () => {
  const pid = Number((await readFile(pidFile, 'utf8').catch(() => '')).trim());
  if (Number.isInteger(pid) && pid > 1) { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
  await rm(pidFile, { force: true });
});
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; } };

test('MSGR-11.295 N1 nit 1 is declined in a source comment right above the unchanged native-module port', () => {
  const source = readFileSync(subjectPath('scripts/release-check.mjs'), 'utf8').split('\n');
  const port = '  nativeModule: async (target) => nativeModuleFacts(target, root),';
  assert.equal(source.filter((line) => line === port).length, 1, 'the port line is unchanged');
  const at = source.indexOf(port);
  const comment = [];
  for (let i = at - 1; i >= 0 && /^\s*\/\//.test(source[i]); i--) comment.unshift(source[i]);
  const joined = comment.join('\n');
  assert.ok(comment.length >= 2, 'a comment block sits right above the port');
  for (const word of ['MSGR-11.295-DESKTOP nit 1 DECLINED', 'wrong-digest', 'native-crypto-storage-load']) assert.ok(joined.includes(word), word);
  assert.ok(!/the packaged libsignal prebuild/.test(source.slice(0, 8).join('\n')), 'the header no longer claims the packaged prebuild is checked');
});

test('MSGR-11.295 N2 nit 2 is declined in a comment right above the Signed evidence step', () => {
  const source = readFileSync(subjectPath('.github/workflows/release.yml'), 'utf8').split('\n');
  const step = '      - name: Signed evidence';
  assert.equal(source.filter((line) => line === step).length, 1);
  const at = source.indexOf(step), comment = [];
  for (let i = at - 1; i >= 0 && /^ {6}#/.test(source[i]); i--) comment.unshift(source[i]);
  const joined = comment.join('\n');
  assert.ok(comment.length >= 2, 'a comment block sits right above the step');
  for (const word of ['MSGR-11.295-DESKTOP nit 2 DECLINED', 'wrong-digest']) assert.ok(joined.includes(word), word);
  assert.ok(source.slice(at, at + 5).some((line) => line.includes('EVIDENCE_B64: ${{ secrets[matrix.evidence_secret] }}')), 'the step itself is unchanged');
});

test('MSGR-11.295 N3 the publish checkout does not persist its write-scoped token; the read-only checkouts are untouched', () => {
  const source = readFileSync(subjectPath('.github/workflows/release.yml'), 'utf8').split('\n');
  const publishAt = source.findIndex((line) => line === '  publish:'), checkoutAt = source.findIndex((line, i) => i > publishAt && /^ {6}- uses: actions\/checkout@/.test(line));
  assert.ok(publishAt > 0 && checkoutAt > publishAt);
  const next = source.findIndex((line, i) => i > checkoutAt && /^ {6}- /.test(line));
  assert.ok(source.slice(checkoutAt, next).some((line) => line.trim() === 'persist-credentials: false'), 'persist-credentials: false on the publish checkout');
  const set = source.filter((line) => /^\s+persist-credentials:/.test(line));
  assert.deepEqual(set, ['          persist-credentials: false'], 'only the publish checkout sets it (the other three hold the read-only default token)');
});

test('MSGR-11.295 N4a a verification tool that hangs is killed and reads failed within the bound', bounded, async (t) => {
  const pidFile = join(tmpdir(), `msgr-11-295-n4a-${process.pid}.pid`);
  await fakeTools(t, { [tools[0]]: `echo $$ > "${pidFile}"\nexec /bin/sleep 20` });
  reapAfter(t, pidFile);
  const started = Date.now();
  assert.equal(await systemCheckPorts.verify(host, artifact, 300), 'failed');
  assert.ok(Date.now() - started < 5000, `returned in ${Date.now() - started} ms`);
  // verify() settles on the tool's 'exit', so the tool is already reaped here: a pid file it never got to write (a loaded host can SIGKILL it at the
  // bound before its first line runs) can no longer appear, and the 20 s sleeper returning 'failed' within the bound is itself the kill. A pid it did
  // record must be gone.
  const recorded = Number((await readFile(pidFile, 'utf8').catch(() => '')).trim());
  if (Number.isInteger(recorded) && recorded > 1) assert.equal(alive(recorded), false, 'the hung tool was killed');
});

test('MSGR-11.295 N4b a hung tool whose grandchild holds stdio still returns within the bound', bounded, async (t) => {
  const pidFile = join(tmpdir(), `msgr-11-295-n4b-${process.pid}.pid`);
  await fakeTools(t, { [tools[0]]: `/bin/sleep 20 &\necho $! > "${pidFile}"\nwait` });
  reapAfter(t, pidFile);
  const started = Date.now();
  assert.equal(await systemCheckPorts.verify(host, artifact, 300), 'failed');
  assert.ok(Date.now() - started < 5000, `returned in ${Date.now() - started} ms`);
});

test('MSGR-11.295 N4c a timed-out first step stops the run, so no later step runs', { timeout: 15_000, skip: skip || (tools.length < 2 ? `${host} has a single verification step` : false) }, async (t) => {
  const dir = await fakeTools(t, { [tools[0]]: 'exec /bin/sleep 20', ...Object.fromEntries(tools.slice(1).map((tool) => [tool, `echo ran > "$(dirname "$0")/${tool}.ran"`])) });
  assert.equal(await systemCheckPorts.verify(host, artifact, 300), 'failed');
  for (const tool of tools.slice(1)) assert.equal(await exists(join(dir, `${tool}.ran`)), false, `${tool} did not run`);
});

test('MSGR-11.295 N4d the per-step timeout is an exported finite integer, bounded well inside the release-check job', () => {
  assert.equal(typeof verifyStepTimeoutMs, 'number');
  assert.ok(Number.isInteger(verifyStepTimeoutMs) && verifyStepTimeoutMs > 0 && verifyStepTimeoutMs <= 600_000, String(verifyStepTimeoutMs));
  assert.ok(3 * verifyStepTimeoutMs < 60 * 60 * 1000, 'the darwin worst case (three steps) is under the job timeout of 60 minutes');
});

test('MSGR-11.295 R1 a tool that exits nonzero reads failed, quickly', bounded, async (t) => {
  await fakeTools(t, { [tools[0]]: 'exit 1' });
  const started = Date.now();
  assert.equal(await systemCheckPorts.verify(host, artifact), 'failed');
  assert.ok(Date.now() - started < 5000);
});

test('MSGR-11.295 R2 a tool that is not installed reads unavailable, not failed', bounded, async (t) => {
  await fakeTools(t, {}, { emptyPath: true });
  assert.equal(await systemCheckPorts.verify(host, artifact), 'unavailable');
});

// Repair round 1 (CI build, ubuntu / Node 22): spawn()'s own `timeout` timer is cleared only on 'exit', never emitted for ENOENT on Node 22, so a missing
// dpkg-sig held the real CLI open for the whole 120 s bound. A process that only asks verify() with no tool on PATH must exit at once, not at the bound.
test('MSGR-11.295 R2b a missing tool leaves no timer behind: the process exits well before the per-step bound', bounded, async (t) => {
  const dir = await fakeTools(t, {}, { emptyPath: true });
  const code = `const m = await import(${JSON.stringify(pathToFileURL(subjectPath('scripts/release-check.mjs')).href)});`
    + `process.stdout.write(await m.systemCheckPorts.verify(${JSON.stringify(host)}, '/nonexistent/artifact', 10000));`;
  const started = Date.now();
  const out = await new Promise((resolve, reject) => execFile(process.execPath, ['--input-type=module', '-e', code], { env: { PATH: dir }, timeout: 14_000 },
    (error, stdout) => (error ? reject(error) : resolve(stdout))));
  assert.equal(out, 'unavailable');
  assert.ok(Date.now() - started < 8000, `exited in ${Date.now() - started} ms (the bound was 10000 ms)`);
});

test('MSGR-11.295 R3 every tool exiting 0 reads verified', bounded, async (t) => {
  await fakeTools(t);
  assert.equal(await systemCheckPorts.verify(host, artifact), 'verified');
});

test('MSGR-11.295 R4 a foreign host is unavailable and runs no tool', bounded, async (t) => {
  const foreign = Object.keys(installerTargets).find((target) => target !== host);
  const dir = await fakeTools(t, Object.fromEntries(tools.map((tool) => [tool, `echo ran > "$(dirname "$0")/${tool}.ran"`])));
  assert.equal(await systemCheckPorts.verify(foreign, artifact), 'unavailable');
  for (const tool of tools) assert.equal(await exists(join(dir, `${tool}.ran`)), false, `${tool} did not run`);
});
