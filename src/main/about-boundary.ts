import { allowedLinkUrl } from './links.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * Settings > Help and About (MSGR-16.12-DESKTOP), reached only through dispatchCapability(). It holds NO store, link, native or
 * network port: only the three injected ports below, so no account, device or key material is reachable from it.
 *   - about.status {} -> {version}: the app's own version (main.ts binds app.getVersion()), answered only when it matches
 *     versionGrammar (a dotted release with an optional pre-release tag of [0-9A-Za-z.-] after the '-'); anything else refuses the
 *     whole call rather than showing a value nobody vouched for. versionGrammar is THE one definition: the release-notes build
 *     step (scripts/release-notes.mjs) imports it from the compiled module, so a version it stamps is one this answers
 *     (MSGR-11.171-DESKTOP).
 *   - about.openLink {link} -> {opened}: `link` names one entry of the CLOSED aboutLinks table; the renderer never carries a URL.
 *     The fixed URL is re-checked by links.ts allowedLinkUrl() (credential-free http/https with a host, the message-link
 *     grammar) and only then handed to the injected opener (main.ts: shell.openExternal, the OS default browser; the window
 *     never navigates). An unknown name refuses the whole call with the opener untouched. At most one open per
 *     minOpenIntervalMs on the monotonic `now`, as links-boundary.ts: a throttled or failed open answers opened: false.
 * The table names only what the repository itself states: the app and its runtime dependency @signalapp/libsignal-client are
 * AGPL-3.0-only, so `license` is the license's published text. Named gap: no project / source / support URL is defined
 * anywhere in the repository, so none is offered. Release notes are NOT here: they stay update.status's (a verified offer only,
 * MSGR-16.17 / MSGR-16.13), so a version or notes never come from unauthenticated advice. Nothing logs.
 */
export const aboutLinks: Readonly<Record<string, string>> = Object.freeze({ license: 'https://www.gnu.org/licenses/agpl-3.0.html' });
export const minOpenIntervalMs = 1000;
export const versionGrammar = /^\d{1,9}\.\d{1,9}\.\d{1,9}(?:-[0-9A-Za-z.-]{1,64})?$/;
export type AboutPorts = Readonly<{ version: () => string; open: (url: string) => Promise<void>; now: () => number }>;
const refused = () => new Error('about refused');

export function aboutBoundary(ports: AboutPorts): CapabilityHandlersFor<'about.status' | 'about.openLink'> {
  let last = Number.NEGATIVE_INFINITY;
  return Object.freeze({
    'about.status': () => {
      const version = ports.version();
      if (typeof version !== 'string' || !versionGrammar.test(version)) throw refused();
      return { schemaVersion: 1, version };
    },
    'about.openLink': async ({ link }: { link: string }) => {
      const fixed = Object.hasOwn(aboutLinks, link) ? aboutLinks[link] : undefined;
      const url = fixed === undefined ? null : allowedLinkUrl(fixed);
      if (url === null) throw refused();
      const at = ports.now();
      if (at - last < minOpenIntervalMs) return { schemaVersion: 1, opened: false };
      last = at;
      try { await ports.open(url); } catch { return { schemaVersion: 1, opened: false }; }
      return { schemaVersion: 1, opened: true };
    },
  });
}
