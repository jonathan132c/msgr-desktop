export function windowPreferences() {
  return { sandbox: true, contextIsolation: true, nodeIntegration: false,
    webSecurity: true, allowRunningInsecureContent: false, webviewTag: false } as const;
}
export function mayNavigate(target: string, entrypoint: string): boolean {
  return target === entrypoint;
}
/**
 * Web request filter: only devtools: and file: loads INSIDE the bundled renderer directory are admitted;
 * everything else (network, other files, traversal, encoded separators, a host-bearing file URL) is cancelled.
 * `rendererRoot` is the renderer directory's file: URL with a trailing slash. File-read denial is enforced
 * here in the main process, not only by the renderer CSP.
 */
export function mayRequest(url: string, rendererRoot: string): boolean {
  if (url.startsWith('devtools:')) return true;
  if (!rendererRoot.startsWith('file:///') || !rendererRoot.endsWith('/') || /[\\]|%2f|%5c/i.test(url)) return false;
  let parsed: URL;
  try { parsed = new URL(url); } catch { return false; }
  return parsed.protocol === 'file:' && parsed.host === '' && parsed.href.startsWith(rendererRoot);
}
/** Every renderer window.open is denied. */
export function windowOpenAction() { return { action: 'deny' } as const; }
/** Every permission request and permission check is refused. */
export function permissionDecision(): false { return false; }

type FieldType = 'string' | 'number' | 'boolean';
type FieldSpec = Readonly<Record<string, FieldType>>;
/**
 * The reviewed renderer capabilities (MSGR-12.1-DESKTOP): the ONLY privileged requests the sandboxed
 * renderer can make, via the frozen `window.msgr.invoke` bridge in src/preload/preload.cjs. Each entry lists
 * the exact request and response fields with their types. No field may carry protocol key material, and no
 * registration or recovery-key capability may ever be added (the phone owns both). Adding a capability is a
 * security review: update this registry, the preload channel list, the serving boundary and their tests together.
 * boundary.status is served by native-boundary.ts; update.status and update.install (MSGR-16.17-DESKTOP) by
 * update-boundary.ts, which never touches the key-adjacent native seam. link.status and link.newCode
 * (MSGR-12.6-DESKTOP) are served by link-boundary.ts: they take no input and return only a state, a reason code and
 * the public QR matrix; no secret, credential or key ever crosses them, and the renderer never types one.
 */
const linkResponse = Object.freeze({ schemaVersion: 'number', state: 'string', reason: 'string', qr: 'string' }) as FieldSpec;
export const capabilities = Object.freeze({
  'boundary.status': Object.freeze({ request: Object.freeze({}) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', boundary: 'string' }) as FieldSpec }),
  'update.status': Object.freeze({ request: Object.freeze({}) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', state: 'string', reason: 'string', offeredVersion: 'string', notes: 'string' }) as FieldSpec }),
  'update.install': Object.freeze({ request: Object.freeze({}) as FieldSpec,
    response: Object.freeze({ schemaVersion: 'number', state: 'string' }) as FieldSpec }),
  'link.status': Object.freeze({ request: Object.freeze({}) as FieldSpec, response: linkResponse }),
  'link.newCode': Object.freeze({ request: Object.freeze({}) as FieldSpec, response: linkResponse }),
});
export type Capability = keyof typeof capabilities;
type LinkView = { schemaVersion: number; state: string; reason: string; qr: string };
export interface CapabilityContract {
  'boundary.status': { request: Record<string, never>; response: { schemaVersion: number; boundary: string } };
  'update.status': { request: Record<string, never>;
    response: { schemaVersion: number; state: string; reason: string; offeredVersion: string; notes: string } };
  'update.install': { request: Record<string, never>; response: { schemaVersion: number; state: string } };
  'link.status': { request: Record<string, never>; response: LinkView };
  'link.newCode': { request: Record<string, never>; response: LinkView };
}
export type CapabilityHandlersFor<K extends Capability> = { readonly [C in K]:
  (request: CapabilityContract[C]['request']) => CapabilityContract[C]['response'] | Promise<CapabilityContract[C]['response']> };
/** The total handler table main.ts serves: every registered channel must have exactly one handler. */
export type CapabilityHandlers = CapabilityHandlersFor<Capability>;
export type CapabilityVerdict = { ok: true; channel: Capability; request: CapabilityContract[Capability]['request'] }
  | { ok: false; reason: 'unknown-capability' | 'malformed-request' };

function exactRecord(value: unknown, spec: FieldSpec): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  const own = Reflect.ownKeys(value), fields = Object.keys(spec);
  return own.length === fields.length && fields.every((f) => Object.hasOwn(value, f)
    && typeof (value as Record<string, unknown>)[f] === spec[f]);
}
/** Fail-closed validation: a typed request only for a registered channel with an exactly-shaped payload. */
export function validateCapabilityRequest(channel: unknown, payload: unknown): CapabilityVerdict {
  if (typeof channel !== 'string' || !Object.hasOwn(capabilities, channel)) return { ok: false, reason: 'unknown-capability' };
  const known = channel as Capability;
  if (!exactRecord(payload, capabilities[known].request)) return { ok: false, reason: 'malformed-request' };
  return { ok: true, channel: known, request: {} };
}
/**
 * The only path from IPC to the native protocol/storage boundary. Refuses (throws 'capability refused', no
 * detail, nothing logged) unless the sender frame is the exact bundled entrypoint, the request validates, and
 * the boundary's response matches the reviewed response schema exactly; a refused request never calls the boundary.
 * A handler table missing the requested channel also refuses.
 */
export async function dispatchCapability(handlers: Partial<CapabilityHandlers>,
  call: { senderUrl: string; entrypoint: string; channel: unknown; payload: unknown }): Promise<unknown> {
  const verdict = mayNavigate(call.senderUrl, call.entrypoint) ? validateCapabilityRequest(call.channel, call.payload) : null;
  const handler = verdict?.ok && Object.hasOwn(handlers, verdict.channel) ? handlers[verdict.channel] : undefined;
  if (!verdict?.ok || typeof handler !== 'function') throw new Error('capability refused');
  const response: unknown = await (handler as (request: Record<string, never>) => unknown)(verdict.request);
  if (!exactRecord(response, capabilities[verdict.channel].response)) throw new Error('capability refused');
  return response;
}
