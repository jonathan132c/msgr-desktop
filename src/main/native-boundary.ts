import type { CapabilityHandlers } from './security.js';

/**
 * The native protocol/storage boundary seam (MSGR-12.1-DESKTOP). It is reached only through
 * dispatchCapability() in security.ts, one handler per reviewed capability. It is a stub today: it holds no
 * keys, and protocol/storage crypto (libsignal) lands behind this seam as a native module in a later MSGR ticket.
 * No handler may accept or return key material; responses are re-checked against the reviewed schema.
 * The diagnostics.* consent channels are not native-seam material: their handlers live in diagnostics.ts and
 * main.ts composes both tables into the one CapabilityHandlers map the dispatcher receives.
 */
export const nativeBoundary: Pick<CapabilityHandlers, 'boundary.status'> = Object.freeze({
  'boundary.status': () => ({ schemaVersion: 1, boundary: 'native-stub' }),
});
