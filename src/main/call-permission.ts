// The call's microphone permission exception, split out of security.ts unchanged for the size gate and re-exported by it,
// so callers keep importing callMediaPermission / callMediaCheck from './security.js'.
import { mayNavigate } from './security.js';

/**
 * The ONE permission exception (MSGR-15.9-DESKTOP, docs/adr/0004-desktop-calling-architecture.md): Electron's 'media' for
 * the microphone ALONE, only for the exact entrypoint, only while the call session asks (`micWanted`). A REQUEST must name
 * exactly mediaTypes ['audio'] (the one place a capture is granted). A CHECK grants no capture: it is admitted for 'audio'
 * or an unspecified type (Chromium's microphone status query; test/call-media/attempts/), never 'video' / 'unknown' or
 * request-shaped details. Everything else stays permissionDecision()'s refusal.
 */
export function callMediaPermission(permission: unknown, details: unknown, entrypoint: string, micWanted: boolean): boolean {
  const d = mediaDetails(permission, details, entrypoint, micWanted);
  return d !== null && Array.isArray(d.mediaTypes) && d.mediaTypes.length === 1 && d.mediaTypes[0] === 'audio';
}
export function callMediaCheck(permission: unknown, details: unknown, entrypoint: string, micWanted: boolean): boolean {
  const d = mediaDetails(permission, details, entrypoint, micWanted);
  return d !== null && d.mediaTypes === undefined && (d.mediaType === 'audio' || d.mediaType === undefined || d.mediaType === null);
}
type MediaDetails = { mediaTypes?: unknown; mediaType?: unknown; requestingUrl?: unknown };
function mediaDetails(permission: unknown, details: unknown, entrypoint: string, micWanted: boolean): MediaDetails | null {
  if (permission !== 'media' || micWanted !== true || typeof details !== 'object' || details === null) return null;
  const d = details as MediaDetails;
  return typeof d.requestingUrl === 'string' && mayNavigate(d.requestingUrl, entrypoint) ? d : null;
}
