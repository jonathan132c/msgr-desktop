/**
 * Device-linking wire codec (MSGR-12.6-DESKTOP): the new-device side of the published provisioning contract
 * (MSGR-7.2-ANDROID's link-qr / provisioning-put / provisioning-plaintext records; the iOS producer is MSGR-7.3-IOS,
 * docs/provisioning.md in msgr-ios) and of PUT /v1/devices/link (MSGR-7.1-SERVER). Pure and strict: every decoder
 * refuses anything off-contract (unknown or missing keys, null, wrong lengths, non-canonical base64) and returns
 * null instead of throwing, so no error text can carry envelope content. Cryptography lives in link-native.ts.
 */
/** The QR scheme and host: msgr://link?address=<provisioning address>&key=<unpadded base64url public key>. */
export const linkUriPrefix = 'msgr://link?';
/** Provisioning addresses are 22 unpadded base64url characters (16 random bytes, MSGR-7.1-SERVER). */
export const addressLength = 22;
/** A serialized libsignal Curve25519 public key: the 0x05 type byte followed by the 32-byte X25519 key. */
export const publicKeyLength = 33;
export const nonceLength = 12;
export const tagLength = 16;
/** Link codes are 43 unpadded base64url characters (32 random bytes, MSGR-7.1-SERVER). */
export const linkCodeLength = 43;
/** The PUT /v1/provisioning/{address} body cap the phone enforces (16 KiB). */
export const maxEnvelopeBytes = 16384;
export const profileKeyLength = 32;
/** The plaintext version this desktop opens. */
export const provisioningVersion = 1;
/** The exact wire field order of each record, as the producers serialize them. */
export const linkQrFields = Object.freeze(['address', 'key'] as const);
export const provisioningPutFields = Object.freeze(['ephemeralPublicKey', 'nonce', 'ciphertext'] as const);
export const provisioningPlaintextFields = Object.freeze(['v', 'aci', 'identityKeyPair', 'linkCode', 'profileKey'] as const);
export const linkRequestFields = Object.freeze(['linkCode', 'registrationId', 'device'] as const);
export const linkResponseFields = Object.freeze(['aci', 'deviceId'] as const);
/** libsignal registration ids are 14-bit and never 0 (the server's schema bounds). */
export const registrationIdRange = Object.freeze({ min: 1, max: 16383 });
export const devicePasswordLength = { min: 16, max: 256 } as const;
export const maxDeviceNameLength = 256;

const base64url = /^[A-Za-z0-9_-]+$/;
const aciPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const utf8 = new TextDecoder('utf-8', { fatal: true });

/** Unpadded base64url of `bytes`. */
export const toBase64Url = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');
/** Bytes of canonical unpadded base64url, or null (empty, padded, foreign characters or non-canonical tail bits). */
export function fromBase64Url(text: unknown): Buffer | null {
  if (typeof text !== 'string' || !base64url.test(text) || text.length % 4 === 1) return null;
  const bytes = Buffer.from(text, 'base64url');
  return bytes.toString('base64url') === text ? bytes : null;
}
/** Bytes of canonical padded standard base64 (the phone's encoding), or null. */
export function fromBase64(text: unknown): Buffer | null {
  if (typeof text !== 'string' || text.length === 0 || text.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return null;
  const bytes = Buffer.from(text, 'base64');
  return bytes.toString('base64') === text ? bytes : null;
}
const isPublicKey = (bytes: Buffer | null): bytes is Buffer => bytes !== null && bytes.length === publicKeyLength && bytes[0] === 0x05;
export const isAddress = (value: unknown): value is string =>
  typeof value === 'string' && value.length === addressLength && fromBase64Url(value) !== null;
export const isAci = (value: unknown): value is string => typeof value === 'string' && aciPattern.test(value);
export const isLinkCode = (value: unknown): value is string =>
  typeof value === 'string' && value.length === linkCodeLength && base64url.test(value);

/** A JSON object whose own keys are exactly `required` plus any of `optional`, in producer order; else null. */
function exactObject(value: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const keys = Object.keys(value);
  if (!required.every((k) => keys.includes(k)) || !keys.every((k) => required.includes(k) || optional.includes(k))) return null;
  return value as Record<string, unknown>;
}
function parseJson(bytes: Uint8Array | string, limit: number): unknown {
  try {
    const text = typeof bytes === 'string' ? bytes : utf8.decode(bytes);
    return text.length === 0 || text.length > limit ? undefined : JSON.parse(text);
  } catch { return undefined; }
}

/** The QR text for an address and a serialized public key; refuses anything the phone's parser would refuse. */
export function linkUri(address: string, publicKey: Uint8Array): string {
  if (!isAddress(address) || !isPublicKey(Buffer.from(publicKey))) throw new Error('link code refused');
  return `${linkUriPrefix}address=${address}&key=${toBase64Url(publicKey)}`;
}
/** The link-qr record of a QR text (the phone side's view; used by tests and the contract suite), or null. */
export function parseLinkUri(text: string): { address: string; key: Buffer } | null {
  if (typeof text !== 'string' || !text.startsWith(linkUriPrefix)) return null;
  const pairs = text.slice(linkUriPrefix.length).split('&').map((p) => p.split('='));
  if (pairs.length !== 2 || pairs.some((p) => p.length !== 2) || pairs[0]?.[0] !== 'address' || pairs[1]?.[0] !== 'key') return null;
  const address = pairs[0]?.[1], key = fromBase64Url(pairs[1]?.[1]);
  return isAddress(address) && isPublicKey(key) ? { address, key } : null;
}

/** The first provisioning socket frame, {"address": "<22 base64url chars>"}; else null. */
export function decodeAddressFrame(frame: unknown): string | null {
  const address = exactObject(parseJson(typeof frame === 'string' ? frame : '', 256), ['address'])?.['address'];
  return isAddress(address) ? address : null;
}

export interface ProvisioningEnvelope { ephemeralPublicKey: Buffer; nonce: Buffer; ciphertext: Buffer }
/** The relayed PUT /v1/provisioning/{address} body (provisioning-put): exact keys, padded base64, exact lengths. */
export function decodeEnvelope(frame: unknown): ProvisioningEnvelope | null {
  if (typeof frame !== 'string' || Buffer.byteLength(frame, 'utf8') > maxEnvelopeBytes) return null;
  const record = exactObject(parseJson(frame, maxEnvelopeBytes), provisioningPutFields);
  if (!record) return null;
  const ephemeralPublicKey = fromBase64(record['ephemeralPublicKey']), nonce = fromBase64(record['nonce']);
  const ciphertext = fromBase64(record['ciphertext']);
  if (!isPublicKey(ephemeralPublicKey) || !nonce || nonce.length !== nonceLength || !ciphertext || ciphertext.length <= tagLength) return null;
  return { ephemeralPublicKey, nonce, ciphertext };
}

/** What the phone hands over (provisioning-plaintext). It never carries a device credential or a history key. */
export interface ProvisioningPlaintext { v: 1; aci: string; identityKeyPair: Buffer; linkCode: string; profileKey: Buffer | null }
/**
 * Decodes the opened plaintext: v === 1, a lowercase aci, a base64 identity key pair (its key validity is checked
 * natively by link-native.ts), a server link code and an OPTIONAL profile key that is 32 bytes and never null when
 * present. Any other key (a device credential, an archive/history key, a phone number) refuses the whole envelope.
 */
export function decodePlaintext(bytes: Uint8Array): ProvisioningPlaintext | null {
  const record = exactObject(parseJson(bytes, maxEnvelopeBytes), provisioningPlaintextFields.slice(0, 4), ['profileKey']);
  if (!record) return null;
  const { v, linkCode } = record;
  // iOS sends the aci lowercased; the Android contract does not pin its case, so compare case-insensitively.
  const aci = typeof record['aci'] === 'string' ? record['aci'].toLowerCase() : null;
  if (v !== provisioningVersion || !isAci(aci) || !isLinkCode(linkCode)) return null;
  const identityKeyPair = fromBase64(record['identityKeyPair']);
  const hasProfileKey = Object.hasOwn(record, 'profileKey');
  const profileKey = hasProfileKey ? fromBase64(record['profileKey']) : null;
  if (!identityKeyPair || (hasProfileKey && (!profileKey || profileKey.length !== profileKeyLength))) return null;
  return { v: provisioningVersion, aci, identityKeyPair, linkCode, profileKey };
}

/** The PUT /v1/devices/link body: field names mirror POST /v1/registration (MSGR-7.1-SERVER). */
export function encodeLinkRequest(linkCode: string, registrationId: number, device: { name: string; password: string }): string {
  const { min, max } = registrationIdRange;
  if (!isLinkCode(linkCode) || !Number.isInteger(registrationId) || registrationId < min || registrationId > max
    || typeof device.name !== 'string' || device.name.length > maxDeviceNameLength || typeof device.password !== 'string'
    || device.password.length < devicePasswordLength.min || device.password.length > devicePasswordLength.max) throw new Error('link request refused');
  return JSON.stringify({ linkCode, registrationId, device: { name: device.name, password: device.password } });
}
/** The 200 response {aci, deviceId}: exactly those keys, a lowercase-normalized uuid aci and a linked device id (>= 2). */
export function decodeLinkResponse(bytes: Uint8Array): { aci: string; deviceId: number } | null {
  const record = exactObject(parseJson(bytes, 4096), linkResponseFields);
  const rawAci = record?.['aci'], deviceId = record?.['deviceId'];
  const aci = typeof rawAci === 'string' ? rawAci.toLowerCase() : null;
  return isAci(aci) && typeof deviceId === 'number' && Number.isInteger(deviceId) && deviceId >= 2 && deviceId <= 0x7fffffff
    ? { aci, deviceId } : null;
}
/** The server error envelope's code ({error: {code, message, requestId}}), or null. */
export function decodeErrorCode(bytes: Uint8Array): string | null {
  const body = parseJson(bytes, 4096) as { error?: { code?: unknown } } | undefined;
  const code = body && typeof body === 'object' ? body.error?.code : undefined;
  return typeof code === 'string' && /^[A-Z_]{1,64}$/.test(code) ? code : null;
}
