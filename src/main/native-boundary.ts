import type { CapabilityHandlersFor } from './security.js';

/**
 * The native protocol/storage boundary seam (MSGR-12.1-DESKTOP). It is reached only through
 * dispatchCapability() in security.ts, one handler per reviewed capability. It is a stub today: it holds no
 * keys, and protocol/storage crypto (libsignal) lands behind this seam as a native module in a later MSGR ticket.
 * No handler may accept or return key material; responses are re-checked against the reviewed schema.
 */
export const nativeBoundary: CapabilityHandlersFor<'boundary.status'> = Object.freeze({
  'boundary.status': () => ({ schemaVersion: 1, boundary: 'native-stub' }),
});
