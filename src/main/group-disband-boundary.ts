import type { GroupDisbander } from './group-disband-send.js';
import type { CapabilityHandlersFor } from './security.js';

/**
 * The disband capability (MSGR-33.5-DESKTOP), reached only through dispatchCapability() (shape and bounds in groups-security.ts
 * beside the other group channels). A group chat crosses as the chat list's opaque row ref; the answer is a closed state word,
 * never an aci, groupId, key or revision.
 *   - groups.disband {ref} -> {state disbanded | forbidden | offline | gone | unavailable}: group-disband-send.ts re-checks THIS
 *     account's admin role against the STORED roster before any network call (a forged call by a member answers forbidden with no
 *     request at all), then makes the one DELETE, sends the groupDisband document to every other roster device and wipes this
 *     computer's copy. `forbidden` is also the relay's own 403; `offline` changes nothing and sends nothing; `gone` = the relay says
 *     the group is already disbanded (this computer wipes it, no document is sent).
 * A malformed ref, or a chat that is not a group, refuses whole (`capability refused`). With no service (unlinked, wiping) it
 * answers unavailable.
 */
export function groupDisbandBoundary(disbander: () => GroupDisbander | null): CapabilityHandlersFor<'groups.disband'> {
  return Object.freeze({
    'groups.disband': async ({ ref }: { ref: string }) => {
      const d = disbander();
      return { schemaVersion: 1, state: d ? await d.disband(ref) : 'unavailable' };
    },
  });
}
