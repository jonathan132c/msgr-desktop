import { readFileSync } from 'node:fs';
import { isTrustRoot } from './update-manifest.js';
import { createUpdater, httpsFeed, type Updater, type UpdaterPorts } from './updater.js';

/**
 * Release update configuration (MSGR-16.17-DESKTOP): the packaging seam between the release build and the shipped
 * updater. The release build writes dist/release-config.json (`msgr-release-config/1`: the release Ed25519 public
 * trust root as SPKI PEM and the https update feed) from the operator's file named by MSGR_RELEASE_CONFIG
 * (scripts/release-config.mjs, run by `npm run build`). The app reads that file at launch through
 * loadReleaseConfig() and composes its updater with composeUpdater(); tests drive the same two functions. Nothing
 * here holds a default: a missing, unreadable or invalid file is an explicit `unconfigured` verdict, and an
 * unconfigured updater makes no network request. No trust root, test signer or feed is ever written in source.
 */
export const releaseConfigFormat = 'msgr-release-config/1';
/** The configuration file's name, beside dist/main/ in the build output (dist/release-config.json). */
export const releaseConfigFile = 'release-config.json';
export const releaseConfigFields = Object.freeze(['format', 'trustRoot', 'feedUrl'] as const);
/** Check schedule of the shipped updater: first check a minute after launch, then every six hours. */
export const releaseSchedule: Readonly<{ firstCheckMs: number; intervalMs: number }> =
  Object.freeze({ firstCheckMs: 60_000, intervalMs: 6 * 60 * 60_000 });
export const maxReleaseConfigBytes = 16384;

export type ReleaseConfig = Readonly<{ state: 'configured'; trustRoot: string; feedUrl: string }
  | { state: 'unconfigured'; reason: 'missing' | 'invalid' }>;

const unconfigured = (reason: 'missing' | 'invalid'): ReleaseConfig => Object.freeze<ReleaseConfig>({ state: 'unconfigured', reason });
const utf8 = new TextDecoder('utf-8', { fatal: true });

/** Validates configuration bytes exactly: the format tag, an Ed25519 SPKI PEM trust root and an https feed. */
export function parseReleaseConfig(bytes: Uint8Array): ReleaseConfig {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > maxReleaseConfigBytes) return unconfigured('invalid');
  let value: unknown;
  try { value = JSON.parse(utf8.decode(bytes)); } catch { return unconfigured('invalid'); }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return unconfigured('invalid');
  const own = Reflect.ownKeys(value);
  if (own.length !== releaseConfigFields.length || !releaseConfigFields.every((k) => Object.hasOwn(value, k))) return unconfigured('invalid');
  const { format, trustRoot, feedUrl } = value as Record<string, unknown>;
  const feed = httpsFeed(feedUrl);
  if (format !== releaseConfigFormat || !isTrustRoot(trustRoot) || !feed || feed.href !== feedUrl) return unconfigured('invalid');
  return Object.freeze<ReleaseConfig>({ state: 'configured', trustRoot, feedUrl: feed.href });
}

/** Reads the build-time configuration file; absent is `missing`, anything unreadable or off-schema `invalid`. */
export function loadReleaseConfig(path: string): ReleaseConfig {
  let bytes: Uint8Array;
  try { bytes = readFileSync(path); } catch (error) {
    return unconfigured((error as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'missing' : 'invalid');
  }
  return parseReleaseConfig(bytes);
}

/** The app's updater composition: the release configuration supplies trust root, feed and schedule; nothing else can. */
export function composeUpdater(release: ReleaseConfig,
  ports: Omit<UpdaterPorts, 'feedUrl' | 'trustRoot' | 'firstCheckMs' | 'intervalMs'>): Updater {
  const configured = release.state === 'configured';
  return createUpdater({ ...ports, feedUrl: configured ? release.feedUrl : null, trustRoot: configured ? release.trustRoot : null,
    firstCheckMs: releaseSchedule.firstCheckMs, intervalMs: releaseSchedule.intervalMs });
}
