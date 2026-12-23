// Controlled MSGR-12.2 inputs for the MSGR-16.3-DESKTOP suites (and the MSGR-33.12 suites that assumed a flag alone protects): a report in which a
// host is observed natively PROTECTED for both capabilities protected rendering requires, plus (unless `records` says) its certification records.
// A policy built here is a fixture proving the policy's rules, NEVER certification evidence (certifiedRecords() stays empty in production, owned by
// MSGR-16.14-DESKTOP).
import { baselineMatrix, buildCapabilityReport, targetOf } from '../../../dist/main/protection-capability.js';
import { build, macHost, nativeObservation, probe, win10Host, win11Host } from '../protection/hosts.mjs';

export const requires = Object.freeze(['screenshot-exclusion', 'recording-history']);
/** {report, identity, records}: `host` observed protected for `requires` and certified (records default: `<target>:<capability>` for each). */
export function certifiedFor(host = macHost(), { records, results = {}, observeHost = host } = {}) {
  const report = buildCapabilityReport(baselineMatrix(build, probe), requires.map((c) => nativeObservation(observeHost, c, results[c] ?? 'protected')));
  return { report, identity: host, records: records ?? requires.map((c) => `${targetOf(host)}:${c}`) };
}
/** The certified fixture for a Node platform word (darwin = macOS 13+, win32 = Windows 11), or null for linux. */
export const certifiedForPlatform = (platform) => (platform === 'darwin' ? certifiedFor(macHost()) : platform === 'win32' ? certifiedFor(win11Host()) : null);
/** Applies it to a messagesFixture (`f.setCertified`), or clears it for linux. */
export function certify(f, platform) {
  const c = certifiedForPlatform(platform);
  if (c) f.setCertified(c.report, c.identity, c.records); else f.setCertified();
  return c;
}
export { baselineMatrix, build, macHost, nativeObservation, probe, win10Host, win11Host };
