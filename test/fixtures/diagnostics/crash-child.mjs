// Controlled crash (MSGR-16.15-DESKTOP): a REAL process that runs the production diagnostics wiring main.ts runs
// (startPrivateDiagnostics + the userData store from dist/main), holds every canary live in memory, reports renderer
// and child crashes whose details carry canaries, then dies of an unhandled rejection followed by an uncaught
// exception whose errors carry canaries. test/diagnostics.test.mjs waits on this process's exit and scans every
// artifact it left in the profile. Usage: node crash-child.mjs <profileDir> <seeded|toggle-on|toggle-off>
import { readFileSync } from 'node:fs';
import { startPrivateDiagnostics } from '../../../dist/main/diagnostics.js';
import * as store from '../../../dist/main/diagnostics-store.js';
import { cipher } from './cipher.mjs';

const [profileDir, mode] = process.argv.slice(2);
if (!profileDir || !['seeded', 'toggle-on', 'toggle-off'].includes(mode)) { process.stdout.write('usage error\n'); process.exit(2); }
const { canaries } = JSON.parse(readFileSync(new URL('./canaries.json', import.meta.url), 'utf8'));
const { name, content, credential, sdp, ice, attachment } = canaries;

const diagnostics = startPrivateDiagnostics({ proc: process, consent: store.loadConsent(profileDir, cipher),
  extra: { appVersion: '0.1.0', platform: process.platform, arch: process.arch }, available: true,
  save: (next) => store.saveConsent(profileDir, next, cipher), sink: (line) => { process.stderr.write(line + '\n'); },
  appendCrash: (line) => store.appendCrashRecord(profileDir, line, cipher), exit: (code) => process.exit(code) });
// A consent change through the production handler applies to collection in this same process.
if (mode !== 'seeded') diagnostics.handlers['diagnostics.setConsent']({ optIn: mode === 'toggle-on' });

// Private data held live at crash time (what a memory-snapshot crash payload would capture).
globalThis.privateState = Object.freeze(Object.fromEntries(Object.entries(canaries).map(([kind, c]) => [kind, c.value])));
const held = Object.values(canaries).flatMap((c) => c.markers).filter((m) => JSON.stringify(globalThis.privateState).includes(m)).length;
process.stdout.write(JSON.stringify({ held, collecting: diagnostics.collecting() }) + '\n');

diagnostics.recordCrash('renderer.gone', { type: 'renderer', reason: 'crashed', exitCode: 11, title: `${name.value}: ${content.value}` });
diagnostics.recordCrash('child.gone', { type: 'Utility', reason: 'oom', exitCode: -1, name: attachment.value, serviceName: credential.value });
const fsError = Object.assign(new Error(`ENOENT: open '/Users/${name.value}/${attachment.value}'`),
  { code: 'ENOENT', path: `/Users/${name.value}/${attachment.value}`, cause: new Error(sdp.value, { cause: new Error(ice.value) }) });
// The rejection is reported before the next macrotask; the crash follows it, so both reach the production handlers.
process.once('unhandledRejection', () => setImmediate(() => { throw fsError; }));
void Promise.reject(Object.assign(new TypeError(`token ${credential.value} for ${content.value}`), { code: credential.value }));
