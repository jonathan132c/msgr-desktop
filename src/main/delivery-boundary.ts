import type { DeliverySession } from './delivery.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * The delivery status capability (MSGR-12.12-DESKTOP), reached only through dispatchCapability(). READ-ONLY: it takes no
 * input, sends and writes nothing, and returns only the connection state ('unlinked' | 'offline' | 'online' |
 * 'incompatible') and how many queued sends are pending or parked, never a message, recipient, guid, credential or key.
 */
export type DeliveryView = { schemaVersion: number; state: string; pending: number; parked: number };

export function deliveryBoundary(delivery: () => DeliverySession): CapabilityHandlersFor<'delivery.status'> {
  return Object.freeze({
    'delivery.status': (): DeliveryView => {
      const { state, pending, parked } = delivery().status();
      return { schemaVersion: 1, state, pending, parked };
    },
  });
}
