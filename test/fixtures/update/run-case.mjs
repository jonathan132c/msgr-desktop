// Drives one named update case through the COMPILED production updater (dist/main/updater.js) and the
// production staging port (dist/main/update-ports.js fileStage) with controlled network, time and install
// state. Returns a host-independent transcript (no paths, no timestamps), which test/updater.test.mjs compares
// to the retained copy under test/fixtures/update/retained/ (digest-pinned in contracts/msgr-16-17-desktop.yaml).
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createUpdater } from '../../../dist/main/updater.js';
import { fileStage } from '../../../dist/main/update-ports.js';
import { artifactUrl, currentVersion, feedUrl, platform, sha256, trusted } from './make-fixtures.mjs';

/** A fetch port answering only the fixture's feed and artifact URLs; it records every request it receives. */
export function fixtureFetch(updateCase, requests = []) {
  return async (url, limit) => {
    requests.push(url === feedUrl ? 'feed' : url === artifactUrl(updateCase.artifactFile) ? 'artifact' : `unexpected:${url}`);
    const body = url === feedUrl ? updateCase.feed : url === artifactUrl(updateCase.artifactFile) ? updateCase.artifact : new Error('not found');
    if (body instanceof Error) throw body;
    if (body.length > limit) throw new Error('response over limit');
    return Uint8Array.from(body);
  };
}
/** A timer port that never fires on its own; tests fire it explicitly and await the callback's own promise. */
export function fakeTimer() {
  const pending = new Map(); let next = 0; const cleared = [];
  return { pending, cleared,
    port: { set: (ms, fn) => { const id = ++next; pending.set(id, { ms, fn }); return id; },
      clear: (id) => { cleared.push(id); pending.delete(id); } },
    fire() { const [id, entry] = [...pending][0] ?? []; if (!entry) throw new Error('no pending timer'); pending.delete(id); return entry.fn(); } };
}

export async function runCase(updateCase) {
  const dir = await mkdtemp(join(tmpdir(), `msgr-update-${updateCase.name}-`));
  const installDir = join(dir, 'installed'); await mkdir(installDir);
  const installMarker = join(installDir, 'version');
  await writeFile(installMarker, `${currentVersion}\n`);
  const before = await readFile(installMarker, 'utf8');
  const requests = []; const installs = []; const logged = [];
  const methods = ['log', 'info', 'warn', 'error', 'debug', 'trace'];
  const saved = methods.map((m) => console[m]);
  try {
    const timer = fakeTimer();
    const updater = createUpdater({ currentVersion, platform, feedUrl, trustRoot: trusted.trustRoot,
      fetch: fixtureFetch(updateCase, requests), stage: fileStage(join(dir, 'pending')),
      install: async (path) => { installs.push(path); }, timer: timer.port, firstCheckMs: 1000, intervalMs: 3600000 });
    for (const m of methods) console[m] = (...args) => { logged.push(m); void args; };
    const snapshot = await updater.check();
    for (const [i, m] of methods.entries()) console[m] = saved[i];
    const pending = join(dir, 'pending');
    const staged = await readdir(pending).catch(() => []);
    const stagedDigests = await Promise.all(staged.map(async (f) => ({ file: f, sha256: sha256(await readFile(join(pending, f))) })));
    return { case: updateCase.name, snapshot, requests, installCalls: installs.length,
      installPreserved: (await readFile(installMarker, 'utf8')) === before, staged: stagedDigests, consoleOutput: logged.length };
  } finally {
    for (const [i, m] of methods.entries()) console[m] = saved[i];
    await rm(dir, { recursive: true, force: true });
  }
}
