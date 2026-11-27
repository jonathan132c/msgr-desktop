// `npm run voice-record:evidence` (MSGR-14.13-DESKTOP): runs the behaviour suites over the compiled production path and retains
// their TAP output and the case list, bound to the current sources (fixtures/voice-record/evidence.mjs digest).
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { digest, retained, root, suites } from './evidence.mjs';
await mkdir(retained, { recursive: true });
// TAP explicitly: a non-TTY child otherwise gets the spec reporter, whose lines carry no `# Subtest:` case names.
const command = ['--test', '--test-reporter=tap', ...suites], output = [];
const child = spawn(process.execPath, command, { cwd: fileURLToPath(root), stdio: ['ignore', 'pipe', 'pipe'] });
const deadline = setTimeout(() => child.kill('SIGTERM'), 300000);
child.stdout.on('data', (b) => output.push(b)); child.stderr.on('data', (b) => output.push(b));
const result = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', (code, signal) => resolve({ code, signal })); }).finally(() => clearTimeout(deadline));
const log = Buffer.concat(output);
await writeFile(new URL('recording.tap', retained), log);
await writeFile(new URL('cases.json', retained), JSON.stringify({ schema: 'msgr-voice-record-cases/1', sourceDigest: await digest(),
  host: `${process.platform}-${process.arch}`, node: process.versions.node, command: ['node', ...command], ...result,
  evidenceLevel: 'controlled production paths (scripted capture edge with genuine AAC frames); not a physical microphone or native permission observation',
  result: result.code === 0 ? 'pass' : 'fail', cases: [...log.toString().matchAll(/^# Subtest: (.+)$/gm)].map((m) => m[1]), recordedAt: new Date().toISOString() }, null, 2) + '\n');
process.stdout.write(log); process.exitCode = result.code ?? 1;
