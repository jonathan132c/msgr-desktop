// Build step (MSGR-16.17-DESKTOP), run by `npm run build` after tsc: writes the packaged app's update configuration
// dist/release-config.json from the operator's file named by MSGR_RELEASE_CONFIG ({ format: 'msgr-release-config/1',
// trustRoot: <release Ed25519 public key, SPKI PEM>, feedUrl: <https feed> }). It validates with the SAME compiled
// parser the app runs (dist/main/release-config.js), so the build can never ship a file the app would refuse.
// Unset: any earlier file is removed and the build is unconfigured (the updater makes no network request). Set but
// invalid or unreadable: the build fails and writes nothing. Only the public trust root is ever read; no value is
// printed. A test signer is never a default: there is no fallback configuration.
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseReleaseConfig, releaseConfigFile, releaseConfigFormat } from '../dist/main/release-config.js';

/**
 * Writes `<outDir>/release-config.json` from `source` (a path, or null for an unconfigured build). Returns the
 * verdict: { status: 'configured' } | { status: 'unconfigured' } | { status: 'refused', reason }.
 */
export async function writeReleaseConfig({ source, outDir }) {
  const target = join(outDir, releaseConfigFile);
  await rm(target, { force: true });
  if (source === null || source === undefined || source === '') return { status: 'unconfigured' };
  let bytes;
  try { bytes = await readFile(source); } catch { return { status: 'refused', reason: 'unreadable' }; }
  const release = parseReleaseConfig(bytes);
  if (release.state !== 'configured') return { status: 'refused', reason: release.reason };
  await writeFile(target, JSON.stringify({ format: releaseConfigFormat, trustRoot: release.trustRoot, feedUrl: release.feedUrl }, null, 2) + '\n');
  return { status: 'configured' };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const outDir = fileURLToPath(new URL('../dist/', import.meta.url));
  const result = await writeReleaseConfig({ source: process.env.MSGR_RELEASE_CONFIG ?? null, outDir });
  if (result.status === 'refused') {
    console.error(`release configuration refused (${result.reason}): MSGR_RELEASE_CONFIG must name a ${releaseConfigFormat} file`);
    process.exit(1);
  }
}
