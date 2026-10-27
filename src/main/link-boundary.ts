import type { LinkFlow } from './provisioning.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * The link capability handlers (MSGR-12.6-DESKTOP), reached only through dispatchCapability() in security.ts, which
 * validates every request and re-checks every response against the reviewed schema. link.status reports the flow's
 * state, a reason code and the QR module matrix (public: it encodes only the provisioning address and the ephemeral
 * PUBLIC key); link.newCode is the "Show a new code" action. Neither accepts input from the renderer, and neither can
 * return the identity key pair, profile key, link code, device password or any other secret: those stay in
 * provisioning.ts / identity-adapter.ts in the main process.
 */
export function linkBoundary(flow: () => LinkFlow): CapabilityHandlersFor<'link.status' | 'link.newCode'> {
  const view = (s: ReturnType<LinkFlow['status']>) => ({ schemaVersion: 1, state: s.state, reason: s.reason, qr: s.qr });
  return Object.freeze({
    'link.status': () => view(flow().status()),
    'link.newCode': async () => view(await flow().newCode()),
  });
}
