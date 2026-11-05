import type { Onboarding } from './onboarding.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * The onboarding capabilities (MSGR-12.13-DESKTOP), reached only through dispatchCapability():
 *   - onboarding.status {}: where launch goes: state undecided | onboarding | done, and the step (username | profile, '' else);
 *     read-only;
 *   - onboarding.username {nickname}: the typed nickname's availability (available | unavailable | invalid | offline) and,
 *     when available, the full username the server assigned (nickname.NN); refused whole outside the username step;
 *   - onboarding.claim {username}: claims exactly the username the last check reserved (claimed | expired | offline); any
 *     other name, or a call outside the username step, is refused whole;
 *   - onboarding.complete {}: finishes onboarding after the claim (profile setup and find contacts skipped); done is false
 *     without a claimed username.
 * None registers an account, reads an address book or carries an aci, number, hash, reservation token, credential or key.
 */
export function onboardingBoundary(onboarding: () => Onboarding):
  CapabilityHandlersFor<'onboarding.status' | 'onboarding.username' | 'onboarding.claim' | 'onboarding.complete'> {
  return Object.freeze({
    'onboarding.status': () => { const s = onboarding().status(); return { schemaVersion: 1, state: s.state, step: s.step }; },
    'onboarding.username': async ({ nickname }: { nickname: string }) => {
      const r = await onboarding().check(nickname);
      return { schemaVersion: 1, state: r.state, username: r.username };
    },
    'onboarding.claim': async ({ username }: { username: string }) => ({ schemaVersion: 1, state: await onboarding().claim(username) }),
    'onboarding.complete': async () => ({ schemaVersion: 1, done: await onboarding().complete() }),
  });
}
