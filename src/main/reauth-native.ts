/**
 * Native reauthentication and credential-storage probes (MSGR-12.2-DESKTOP), main process only, pure over structural ports (no electron
 * import). Fresh reauthentication (Touch ID, an OS password, Windows Hello, a Linux polkit prompt) is a DIFFERENT operation from
 * credential storage (Keychain, DPAPI, Secret Service), and the two never share a result type: a storage answer is refused by
 * protection-capability.ts unlockDecision() as `not-authentication`.
 *
 * Electron 45 offers a native reauthentication prompt only on macOS (systemPreferences.promptTouchID); the macOS account password,
 * Windows Hello and Linux have no API here, so those answer `unavailable` with a requirement word (a reviewed native addon would be
 * needed). No password, secret or credential is ever a parameter, a field or a log line: the OS owns the prompt, and the result
 * carries only an outcome word, the method, an opaque session nonce and a time. A result produced here is an OBSERVATION; it never
 * certifies anything (protection-capability.ts certifiedRecords() is empty until MSGR-16.14-DESKTOP).
 */
import type { SecretStore } from './secret-store.js';
import type { AuthCapability, ReauthMethod, ReauthResult, StorageResult } from './protection-capability.js';

/** The subset of Electron's systemPreferences this adapter uses. */
export interface SystemPreferencesLike {
  canPromptTouchID?(): boolean;
  promptTouchID?(reason: string): Promise<void>;
}
export interface ReauthPorts { systemPreferences?: SystemPreferencesLike | null; platform: string; now(): number }
export interface ReauthCapabilityView { capability: AuthCapability; available: boolean; requirement: string }
export interface Reauth {
  /** What this build can attempt on this platform; `available` is API presence only, never an observation. */
  capabilities(): readonly ReauthCapabilityView[];
  /** One OS-owned prompt. Resolves with an outcome word; never rejects for a user cancel, a failure or a missing API. */
  authenticate(reason: string, sessionNonce: string, method?: ReauthMethod): Promise<ReauthResult>;
}

const requirements: Record<ReauthMethod, string> = {
  'touch-id': 'macos-touch-id-hardware-and-enrolled-finger',
  password: 'electron-45-has-no-os-password-prompt',
  'windows-hello': 'electron-45-has-no-windows-hello-api',
  linux: 'electron-45-has-no-linux-reauth-api',
};
const methods = Object.freeze(Object.keys(requirements) as ReauthMethod[]);
const defaultMethod: Record<string, ReauthMethod> = { darwin: 'touch-id', win32: 'windows-hello', linux: 'linux' };
/** A recognizable user cancel (macOS LAErrorUserCancel / SystemCancel / AppCancel wording); any other rejection is a failure. */
const userCancel = /cancel/i;

export function electronReauth(ports: ReauthPorts): Reauth {
  const touchId = (): boolean => {
    try { return ports.platform === 'darwin' && typeof ports.systemPreferences?.promptTouchID === 'function' && ports.systemPreferences.canPromptTouchID?.() === true; } catch { return false; }
  };
  const result = (kind: ReauthResult['kind'], method: ReauthMethod, sessionNonce: string): ReauthResult =>
    Object.freeze({ kind, method, source: 'native', sessionNonce, at: ports.now(), requirement: requirements[method] });
  return Object.freeze({
    capabilities(): readonly ReauthCapabilityView[] {
      const views: ReauthCapabilityView[] = [
        { capability: 'reauth-password', available: false, requirement: requirements.password },
        { capability: 'reauth-touch-id', available: touchId(), requirement: requirements['touch-id'] },
        { capability: 'reauth-windows-hello', available: false, requirement: requirements['windows-hello'] },
        { capability: 'reauth-linux', available: false, requirement: requirements.linux },
      ];
      return Object.freeze(views.map((view) => Object.freeze(view)));
    },
    async authenticate(reason: string, sessionNonce: string, method: ReauthMethod = defaultMethod[ports.platform] ?? 'linux'): Promise<ReauthResult> {
      if (typeof reason !== 'string' || reason.length === 0 || reason.length > 200 || /[\u0000-\u001f]/.test(reason)) throw new Error('reauthentication reason refused');
      if (typeof sessionNonce !== 'string' || !/^[0-9a-zA-Z_-]{8,128}$/.test(sessionNonce)) throw new Error('reauthentication session refused');
      if (!methods.includes(method)) throw new Error('unknown reauthentication method');
      if (method !== 'touch-id' || !touchId()) return result('unavailable', method, sessionNonce);
      try {
        await ports.systemPreferences!.promptTouchID!(reason);
        return result('authenticated', method, sessionNonce);
      } catch (error) {
        const message = error instanceof Error ? error.message : '';
        return result(userCancel.test(message) ? 'cancelled' : 'failed', method, sessionNonce);
      }
    },
  });
}

/** Whether the OS secret store would wrap a key now. This is storage, never reauthentication. */
export async function credentialStorageProbe(store: Pick<SecretStore, 'availability'>): Promise<StorageResult> {
  let status: StorageResult['status'] = 'unavailable';
  try { const answer = await store.availability(); if (answer === 'available' || answer === 'locked' || answer === 'missing') status = answer; } catch { /* unavailable */ }
  return Object.freeze({ kind: 'storage', status, source: 'native' });
}
