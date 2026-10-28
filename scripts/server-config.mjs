// Build step (MSGR-12.6-DESKTOP), run by `npm run build` after tsc: writes dist/server-config.json (the msgr server
// origin the link flow talks to) from the operator's file named by MSGR_SERVER_CONFIG ({ format:
// 'msgr-server-config/1', origin: 'https://<host>' }). It validates with the SAME compiled parser the app runs
// (dist/main/link-ports.js). Unset: any earlier file is removed and linking is unconfigured (no network request).
// Set but invalid or unreadable: the build fails and writes nothing. There is no default origin.
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseServerConfig, serverConfigFile, serverConfigFormat } from '../dist/main/link-ports.js';

/** Writes `<outDir>/server-config.json` from `source` (a path, or null). Returns { status } like release-config.mjs. */
export async function writeServerConfig({ source, outDir }) {
  const target = join(outDir, serverConfigFile);
  await rm(target, { force: true });
  if (source === null || source === undefined || source === '') return { status: 'unconfigured' };
  let bytes;
  try { bytes = await readFile(source); } catch { return { status: 'refused', reason: 'unreadable' }; }
  const server = parseServerConfig(bytes);
  if (server.state !== 'configured') return { status: 'refused', reason: server.reason };
  await writeFile(target, JSON.stringify({ format: serverConfigFormat, origin: server.origin }, null, 2) + '\n');
  return { status: 'configured' };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const outDir = fileURLToPath(new URL('../dist/', import.meta.url));
  const result = await writeServerConfig({ source: process.env.MSGR_SERVER_CONFIG ?? null, outDir });
  if (result.status === 'refused') {
    console.error(`server configuration refused (${result.reason}): MSGR_SERVER_CONFIG must name a ${serverConfigFormat} file`);
    process.exit(1);
  }
}
