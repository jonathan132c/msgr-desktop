import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { digestDir, heldByMain, makeDigestDir, writeEvidence } from '../../evidence-dir.mjs';
import { digest, recordingSources, recordingSuites, retained, root, sources, suites } from './evidence.mjs';
// TAP explicitly: a non-TTY child otherwise gets the spec reporter, whose lines carry no `# Subtest:` case names.
async function retain(files, inventory, logName, reportName) {
  // One producer, two sets: a ticket that changes only recording sources leaves the playback set current and main-held,
  // and rewriting it would be refused (write-once). Skip a set whose report main already holds; run the rest.
  const sourceDigest = await digest(inventory);
  if (process.env.EVIDENCE_OVERWRITE !== '1' && heldByMain(new URL(reportName, digestDir(retained, sourceDigest)))) {
    console.log(`voice:evidence: ${reportName} for ${sourceDigest.slice(0, 16)} is already on main; skipped`);
    return;
  }
  const command = ['--test', '--test-reporter=tap', ...files], output = [];
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const child = spawn(process.execPath, command, { cwd: fileURLToPath(root), stdio: ['ignore', 'pipe', 'pipe'], env });
  const deadline = setTimeout(() => child.kill('SIGTERM'), 180000);
  child.stdout.on('data', (b) => output.push(b)); child.stderr.on('data', (b) => output.push(b));
  const result = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', (code, signal) => resolve({ code, signal })); }).finally(() => clearTimeout(deadline));
  // Each set (playback, recording) goes to the <digest16>/ directory of the digest it records.
  const log = Buffer.concat(output), dir = await makeDigestDir(retained, sourceDigest);
  await writeEvidence(new URL(logName, dir), log);
  await writeEvidence(new URL(reportName, dir), JSON.stringify({ schema: 'msgr-voice-cases/1', sourceDigest,
    host: `${process.platform}-${process.arch}`, node: process.versions.node, command: ['node', ...command], ...result,
    evidenceLevel: 'controlled production paths; injected output is not AAC/native audible proof', result: result.code === 0 ? 'pass' : 'fail',
    cases: [...log.toString().matchAll(/^# Subtest: (.+)$/gm)].map((m) => m[1]), recordedAt: new Date().toISOString() }, null, 2) + '\n');
  if (result.code !== 0) process.exitCode = result.code ?? 1;
  process.stdout.write(log);
}
await retain(suites, sources, 'playback.tap', 'cases.json');
await retain(recordingSuites, recordingSources, 'recording.tap', 'recording-cases.json');
