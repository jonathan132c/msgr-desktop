// COUNTERPART-CONTRACT FIXTURE (MSGR-12.5-DESKTOP, test build only): the msgr-server PUT /v1/keys request contract as
// the server enforces it, transcribed rule for rule from msgr-server src/keys/routes.ts at MSGR-1.10-SERVER (the fastify
// body schema + parseKeyUpload) and src/auth/device-auth.ts (Basic <aci>.<deviceId>:<password>). The governing wire
// decision is contracts/msgr-1-10-server.yaml (published to the MSGR board): Curve25519 keys serialized (0x05 + 32 = 33
// bytes), Kyber-1024 keys RAW (1568 bytes, libsignal's 0x08 type byte NOT sent, the 1569-byte serialized form refused by
// name), 64-byte signatures over the serialized key, all five fields required and non-null, additionalProperties false.
// The server's own retained native vectors (server-native-prekey-vectors.json, copied verbatim from msgr-server
// src/keys/native-prekey-vectors.json, libsignal 0.105.0) must pass this transcription, which keeps it honest; the
// desktop's production upload must pass it too. A refusal returns the server's 400 message (it names the field).
export const counterpart = Object.freeze({
  producer: 'MSGR-1.10-SERVER', contract: 'msgr-prekey-upload-v1', endpoint: 'PUT /v1/keys', success: 204,
  sources: ['msgr-server src/keys/routes.ts (KEY_UPLOAD_FIELDS, signedKeySchema, parseKeyUpload)', 'msgr-server src/auth/device-auth.ts'],
  vectors: 'test/fixtures/prekeys/server-native-prekey-vectors.json',
});
export const KEY_UPLOAD_FIELDS = Object.freeze(['identityKey', 'signedPreKey', 'pqLastResortPreKey', 'oneTimePreKeys', 'pqOneTimePreKeys']);
export const CURVE_PUBLIC_KEY_BYTES = 33, KYBER_PUBLIC_KEY_BYTES = 1568, KYBER_SERIALIZED_KEY_BYTES = 1569, SIGNATURE_BYTES = 64;
export const MAX_KEY_ID = 2_147_483_647, ONE_TIME_POOL_CAP = 100;

class Refused extends Error {}
const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const base64 = (max) => (v, field) => {
  if (typeof v !== 'string' || v.length < 1 || v.length > max || !/^[A-Za-z0-9+/]*={0,2}$/.test(v)) throw new Refused(`body/${field} schema`);
};
const curveKey = base64(64), kyberKey = base64(2200), signatureField = base64(128);
const keyId = (v, field) => { if (!Number.isInteger(v) || v < 0 || v > MAX_KEY_ID) throw new Refused(`body/${field}.keyId schema`); };
const exactKeys = (v, keys, field) => {
  if (!isObj(v)) throw new Refused(`body/${field} must be object`);
  for (const k of keys) if (!Object.hasOwn(v, k)) throw new Refused(`body/${field} must have required property '${k}'`);
  for (const k of Object.keys(v)) if (!keys.includes(k)) throw new Refused(`body/${field} must NOT have additional properties`);
};
function schema(body) {
  exactKeys(body, KEY_UPLOAD_FIELDS, 'body');
  curveKey(body.identityKey, 'identityKey');
  const signed = (k, f, key) => { exactKeys(k, ['keyId', 'publicKey', 'signature'], f); keyId(k.keyId, f); key(k.publicKey, `${f}.publicKey`); signatureField(k.signature, `${f}.signature`); };
  signed(body.signedPreKey, 'signedPreKey', curveKey);
  signed(body.pqLastResortPreKey, 'pqLastResortPreKey', kyberKey);
  const oneTimeItem = (k, i) => {
    exactKeys(k, ['keyId', 'publicKey'], `oneTimePreKeys/${i}`); keyId(k.keyId, `oneTimePreKeys/${i}`); curveKey(k.publicKey, `oneTimePreKeys/${i}.publicKey`);
  };
  for (const [f, item] of [['oneTimePreKeys', oneTimeItem], ['pqOneTimePreKeys', (k, i) => signed(k, `pqOneTimePreKeys/${i}`, kyberKey)]]) {
    if (!Array.isArray(body[f]) || body[f].length > ONE_TIME_POOL_CAP) throw new Refused(`body/${f} schema`);
    body[f].forEach(item);
  }
}
const base64Bytes = (value) => {
  const buf = Buffer.from(value, 'base64');
  return buf.toString('base64').replace(/=+$/, '') === value.replace(/=+$/, '') ? buf : undefined;
};
const decode = (value, field, bytes) => {
  const buf = base64Bytes(value);
  if (buf === undefined || buf.length !== bytes) throw new Refused(`${field} must be base64 of ${bytes} bytes`);
  return buf;
};
const decodeCurveKey = (value, field) => {
  const buf = decode(value, field, CURVE_PUBLIC_KEY_BYTES);
  if (buf[0] !== 0x05) throw new Refused(`${field} must start with the Curve25519 key type byte 0x05`);
  return buf;
};
const decodeKyberKey = (value, field) => {
  const buf = base64Bytes(value);
  if (buf !== undefined && buf.length === KYBER_SERIALIZED_KEY_BYTES && buf[0] === 0x08) {
    throw new Refused(`${field} must be the raw 1568-byte Kyber-1024 key without libsignal's 0x08 type byte`);
  }
  return decode(value, field, KYBER_PUBLIC_KEY_BYTES);
};
const decodeSigned = (key, field, decodeKey) => ({ keyId: key.keyId, publicKey: decodeKey(key.publicKey, `${field}.publicKey`),
  signature: decode(key.signature, `${field}.signature`, SIGNATURE_BYTES) });
const uniqueIds = (keys, field) => {
  const seen = new Set();
  keys.forEach((k, i) => { if (seen.has(k.keyId)) throw new Refused(`${field}[${i}].keyId repeats an earlier keyId`); seen.add(k.keyId); });
};

/** The server's verdict on one JSON body text: { status: 204, upload } or { status: 400, message }. */
export function serverParse(text) {
  try {
    const body = JSON.parse(text);
    schema(body);
    uniqueIds(body.oneTimePreKeys, 'oneTimePreKeys'); uniqueIds(body.pqOneTimePreKeys, 'pqOneTimePreKeys');
    return { status: 204, upload: {
      identityKey: decodeCurveKey(body.identityKey, 'identityKey'),
      signedPreKey: decodeSigned(body.signedPreKey, 'signedPreKey', decodeCurveKey),
      pqLastResortPreKey: decodeSigned(body.pqLastResortPreKey, 'pqLastResortPreKey', decodeKyberKey),
      oneTimePreKeys: body.oneTimePreKeys.map((k, i) => ({ keyId: k.keyId, publicKey: decodeCurveKey(k.publicKey, `oneTimePreKeys[${i}].publicKey`) })),
      pqOneTimePreKeys: body.pqOneTimePreKeys.map((k, i) => decodeSigned(k, `pqOneTimePreKeys[${i}]`, decodeKyberKey)),
    } };
  } catch (error) {
    if (error instanceof Refused || error instanceof SyntaxError) return { status: 400, message: error.message };
    throw error;
  }
}
/** The server's device-auth reading of an authorization header: { aci, deviceId, password } or null (one fixed 401). */
export function serverDeviceAuth(header) {
  const m = /^basic ([A-Za-z0-9+/]+={0,2})$/i.exec(header ?? '');
  if (!m) return null;
  const text = Buffer.from(m[1], 'base64').toString('utf8');
  const at = text.indexOf(':');
  const u = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([1-9][0-9]{0,4})$/i.exec(at < 0 ? '' : text.slice(0, at));
  return u ? { aci: u[1], deviceId: Number(u[2]), password: text.slice(at + 1) } : null;
}
