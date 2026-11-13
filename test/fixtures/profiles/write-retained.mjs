// Controller-owned runner. Retains ACTUAL terminal outcomes; never manufactures passes or native/live observations.
import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { profileDigest, profileSuites, pendingObservations } from './evidence.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...profileSuites], { cwd: root, encoding: 'utf8', timeout: 900000, maxBuffer: 32 * 1024 * 1024 });
const output = `${run.stdout ?? ''}${run.stderr ?? ''}`.split(root).join('<repo>/');
const cases = [...output.matchAll(/^(ok|not ok) \d+ - (.+)$/gm)].map((m) => ({ name: m[2], result: m[1] === 'ok' ? 'passed' : 'failed' }));
const status = run.status === 0 && !run.error && cases.length >= 30 && cases.every((c) => c.result === 'passed') ? 'passed' : 'failed';
const retained = new URL('retained/', import.meta.url); await mkdir(retained, { recursive: true });
await writeFile(new URL('driven-tests.tap', retained), output);
const report = { ticket: 'MSGR-15.18-DESKTOP', sourceDigest: await profileDigest(), producedAt: new Date().toISOString(),
  environment: { platform: process.platform, arch: process.arch, node: process.versions.node },
  command: `node --test --test-reporter=tap ${profileSuites.join(' ')}`, exitCode: run.status, signal: run.signal, status, cases,
  outputSha256: createHash('sha256').update(output).digest('hex'),
  pending: [...pendingObservations, 'Electron native observations are separate, not inferred from this Node run'] };
await writeFile(new URL('profiles-cases.json', retained), `${JSON.stringify(report, null, 2)}\n`);
process.stdout.write(`profile suites ${status}: ${cases.length} terminal cases retained\n`); process.exitCode = status === 'passed' ? 0 : 1;
