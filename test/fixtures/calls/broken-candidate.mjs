// TEST BUILD ONLY (MSGR-15.9-DESKTOP): the broken-candidate proofs of the named regressions. As a module, brokenModule(name)
// returns ONE compiled production module (or the launcher's evidence rules) with exactly ONE guarantee removed, written beside it
// as a *-broken-<name>.js / .mjs file so its relative imports resolve (build / test output, never shipped):
//   R1 tone-check     test/call-media/evidence.mjs toneReadable() ignores the fake-device read failure line
//   R2 failed-capture test/call-media/evidence.mjs verdict() records a run without host audio capture as `failed`
//   R3 presence-only  test/call-media/evidence.mjs callPlaceVisible() accepts any present #call-place (no measurement)
//   R4 relay-check    dist/main/call-codec.js secureSdp() admits non-relay candidates in this computer's own description
//   R5 log-sdp        dist/main/call.js logs the host's session description before sealing it
// As a script (node test/fixtures/calls/broken-candidate.mjs, after npm run build) it runs each candidate's suite with it
// (MSGR_CALLS_BREAK) and once in production, requires every named test to go RED against its candidate (a guard that passes
// against it pins nothing) and the production runs to be green, and writes test/fixtures/calls/retained/msgr-15-9-broken-candidates.log.
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = new URL('../../../', import.meta.url);
const edits = {
  'tone-check': { file: 'test/call-media/evidence.mjs', find: 'return typeof stderr === \'string\' && !fakeDeviceFailure.test(stderr);', put: 'return typeof stderr === \'string\';' },
  'failed-capture': { file: 'test/call-media/evidence.mjs', find: "if (!capture || capture.available !== true) return { status: 'incomplete',", put: "if (!capture || capture.available !== true) return { status: 'failed'," },
  'presence-only': { file: 'test/call-media/evidence.mjs', find: '  if (!m || m.present !== true) return false;\n', put: '  return Boolean(m && m.present === true);\n' },
  'relay-check': { file: 'dist/main/call-codec.js', find: "return !relayOnly || lines.filter((l) => l.startsWith('a=candidate:')).every((l) => / typ relay( |$)/.test(l));", put: 'return true;' },
  'log-sdp': { file: 'dist/main/call.js', find: '        return answer.sdp;\n', put: '        console.log(answer.sdp);\n        return answer.sdp;\n' },
};
const brokenPath = (file, name) => file.replace(/\.(m?js)$/, `-broken-${name}.$1`);
/** call.js imports call-codec.js: the relay-check candidate needs a call.js copy importing the broken codec. */
async function write(name) {
  const edit = edits[name];
  if (!edit) throw new Error(`unknown broken candidate ${name}`);
  const source = await readFile(new URL(edit.file, root), 'utf8');
  if (!source.includes(edit.find)) throw new Error(`broken candidate ${name}: the production guarantee was not found verbatim in ${edit.file}`);
  await writeFile(new URL(brokenPath(edit.file, name), root), source.replace(edit.find, edit.put));
  if (name !== 'relay-check') return new URL(brokenPath(edit.file, name), root);
  const call = await readFile(new URL('dist/main/call.js', root), 'utf8');
  await writeFile(new URL(brokenPath('dist/main/call.js', name), root), call.replace("from './call-codec.js'", `from './call-codec-broken-${name}.js'`));
  return new URL(brokenPath('dist/main/call.js', name), root);
}
/** The module a suite loads for candidate `name`: the call service for R4 / R5, the evidence rules for R1-R3. */
export async function brokenModule(name) {
  return import((await write(name)).href);
}
export const evidenceModule = async () => (['tone-check', 'failed-capture', 'presence-only'].includes(process.env.MSGR_CALLS_BREAK ?? '')
  ? brokenModule(process.env.MSGR_CALLS_BREAK) : import('../../call-media/evidence.mjs'));

const runs = [
  { name: 'tone-check', suite: 'test/call-media-evidence.test.mjs', red: ['MSGR-15.9 R1 a tone the sandboxed audio service could not read (the fake-device failure line) fails the tone check'] },
  { name: 'failed-capture', suite: 'test/call-media-evidence.test.mjs', red: ['MSGR-15.9 R2 a run whose host audio capture is unavailable is INCOMPLETE evidence, never a failed criterion'] },
  { name: 'presence-only', suite: 'test/call-media-evidence.test.mjs', red: ['MSGR-15.9 R3 the Call control (call-place) counts as visible only by measurement: hidden, zero-sized, off-screen or covered is not visible'] },
  { name: 'relay-check', suite: 'test/calls-failures.test.mjs', red: ['MSGR-15.9 AC2 Always relay: this computer\'s description carrying a host or reflexive candidate is never sent; the call ends failed-media'] },
  { name: 'log-sdp', suite: 'test/calls-signaling.test.mjs', red: ['MSGR-15.9 AC1 production call path: signaling and key agreement complete, the call ends cleanly, no plaintext reaches the relay and nothing secret is logged'] },
];
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cwd = fileURLToPath(root), env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const lines = [`# MSGR-15.9-DESKTOP broken-candidate proofs (R1..R5), Node ${process.versions.node} on ${process.platform}-${process.arch}`];
  try {
    for (const { name, suite, red: expected } of [...runs, ...[...new Set(runs.map((r) => r.suite))].map((suite) => ({ name: '', suite, red: [] }))]) {
      const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', suite], { cwd, env: { ...env, MSGR_CALLS_BREAK: name },
        encoding: 'utf8', timeout: 600_000, maxBuffer: 16 * 1024 * 1024 });
      const red = [...(run.stdout ?? '').matchAll(/^\s*not ok \d+ - (.+)$/gm)].map((m) => m[1]);
      const label = `${suite} ${name || 'production (no candidate)'}`;
      for (const test of expected) if (!red.includes(test)) throw new Error(`${label}: "${test}" stayed green, so it pins nothing`);
      if (!name && (run.status !== 0 || red.length !== 0)) throw new Error(`${label} is not green: ${red.join('; ')}`);
      lines.push(`## ${label}: exit ${run.status}; red: ${red.length ? red.join(' | ') : 'none'}`);
      lines.push(...(run.stdout ?? '').replaceAll(cwd, './').split('\n').filter((l) => /^\s*(not )?ok \d+ - |^# (tests|pass|fail) /.test(l)));
    }
  } finally { for (const name of Object.keys(edits)) { await rm(new URL(brokenPath(edits[name].file, name), root), { force: true }); await rm(new URL(brokenPath('dist/main/call.js', name), root), { force: true }); } }
  await mkdir(new URL('retained/', import.meta.url), { recursive: true });
  await writeFile(new URL('retained/msgr-15-9-broken-candidates.log', import.meta.url), `${lines.join('\n')}\n`);
}
