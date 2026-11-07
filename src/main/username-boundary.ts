import type { CapabilityHandlersFor } from './security.js';
import type { Usernames } from './username.js';

/**
 * Settings > Username (MSGR-16.4-DESKTOP), reached only through dispatchCapability():
 *   - username.status {}: state unavailable | none | set, the nickname, its read-only .NN suffix, the CURRENT opaque link
 *     ('' while none is minted) and its QR module matrix (rows of 0/1 joined by '/'; '' without a link); read-only;
 *   - username.check {nickname}: available (+ the username the server reserved) | current | invalid | not-allowed |
 *     no-free-number | offline; refused whole without a username;
 *   - username.change {username}: changed (+ the username that stuck) | expired | not-allowed | no-free-number | offline;
 *     refused whole for anything but the newest check's reservation;
 *   - username.copyLink {}: the stored link written to the OS clipboard by the main process; a flag out, never the text;
 *   - username.resetLink {}: reset | none | offline: a fresh link that replaces (invalidates) the prior one.
 * None carries an aci, device id, password, reservation token, link key alone, or any credential: the link (which carries
 * its key in the fragment, by design: it is what is shared) is the only secret-adjacent value, and only the one the user sees.
 */
export function usernameBoundary(usernames: () => Usernames):
  CapabilityHandlersFor<'username.status' | 'username.check' | 'username.change' | 'username.copyLink' | 'username.resetLink'> {
  return Object.freeze({
    'username.status': () => ({ schemaVersion: 1, ...usernames().status() }),
    'username.check': async ({ nickname }: { nickname: string }) => ({ schemaVersion: 1, ...(await usernames().check(nickname)) }),
    'username.change': async ({ username }: { username: string }) => ({ schemaVersion: 1, ...(await usernames().change(username)) }),
    'username.copyLink': () => ({ schemaVersion: 1, copied: usernames().copyLink() }),
    'username.resetLink': async () => ({ schemaVersion: 1, state: await usernames().resetLink() }),
  });
}
