// TEST BUILD ONLY (MSGR-12.6-DESKTOP): the phone and server sides of device linking, as controlled fakes for the
// desktop's production link flow. The phone seal is the MSGR-7.3-IOS construction (docs/provisioning.md in msgr-ios:
// libsignal ephemeral key + agreement + HKDF "msgr-provisioning", AES-256-GCM, no AAD) and is proven equal to the iOS
// producer by reproducing its pinned vector byte for byte (test/provisioning.test.mjs). Fixture keys never leave this
// directory: production code never imports it.
import { createCipheriv, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { hkdf, IdentityKeyPair, PrivateKey, PublicKey } from '@signalapp/libsignal-client';

export const iosVector = JSON.parse(await readFile(new URL('./ios-vector.json', import.meta.url), 'utf8'));
export const serverResponses = JSON.parse(await readFile(new URL('./server-responses.json', import.meta.url), 'utf8'));
const u8 = (b) => new Uint8Array(b);

/** The iOS plaintext encoding: keys v, aci, identityKeyPair, linkCode, then profileKey only when present. */
export function plaintextJson({ v = 1, aci, identityKeyPair, linkCode, profileKey = null, extra = null }) {
  const record = { v, aci, identityKeyPair: Buffer.from(identityKeyPair).toString('base64'), linkCode };
  if (profileKey !== null) record.profileKey = Buffer.from(profileKey).toString('base64');
  return Buffer.from(JSON.stringify(extra ? { ...record, ...extra } : record), 'utf8');
}
/** Seals `plaintext` for the desktop's scanned public key, as the phone does; returns the relayed frame text. */
export function seal(plaintext, desktopPublicKey, { ephemeral = PrivateKey.generate(), nonce = randomBytes(12) } = {}) {
  const agreement = ephemeral.agree(PublicKey.deserialize(u8(desktopPublicKey)));
  const key = Buffer.from(hkdf(32, agreement, u8(Buffer.from('msgr-provisioning')), new Uint8Array(0)));
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const body = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  return JSON.stringify({ ephemeralPublicKey: Buffer.from(ephemeral.getPublicKey().serialize()).toString('base64'),
    nonce: Buffer.from(nonce).toString('base64'), ciphertext: body.toString('base64') });
}
export const fixturePrivateKey = (hex) => PrivateKey.deserialize(u8(Buffer.from(hex, 'hex')));
export const newIdentity = () => Buffer.from(IdentityKeyPair.generate().serialize());
export const linkCode = (fill = 'A') => fill.repeat(43);
export const aci = '6f1a2b3c-4d5e-4f60-8172-8394a5b6c7d8';
export const otherAci = '0b9c8d7e-6f5a-4b3c-9d2e-1f0a9b8c7d6e';

/** A provisioning channel the test drives: deliver(frame) relays the phone's envelope; close() ends it. */
export function fakeChannel(address) {
  const frames = [], waiters = [];
  let closed = false;
  const push = (frame) => { const w = waiters.shift(); if (w) w(frame); else frames.push(frame); };
  return {
    address,
    next: () => (frames.length ? Promise.resolve(frames.shift()) : closed ? Promise.resolve(null) : new Promise((r) => waiters.push(r))),
    close: () => { if (!closed) { closed = true; push(null); while (waiters.length) waiters.shift()(null); } },
    deliver: (frame) => push(frame),
    get closed() { return closed; },
  };
}
/**
 * Controlled ports: channels are recorded, putLink answers from `respond`, time from `clock`. MSGR-11.59-DESKTOP: every
 * timer the flow arms is recorded in `timers` ({ms, fire(), force(), cancelled}); nothing fires until the test calls fire()
 * (a no-op once cancelled) or force() (fires even after a cancel: a timer whose cancel raced its expiry).
 */
export function controlledPorts({ native, store, respond, clock = { now: 1_700_000_000_000 } }) {
  const channels = [], puts = [], timers = [];
  let counter = 0;
  return {
    channels, puts, clock, timers,
    ports: {
      native, store, now: () => clock.now,
      timer: (ms, fire) => {
        const armed = { ms, cancelled: false, fire: () => { if (!armed.cancelled) fire(); }, force: () => fire() };
        timers.push(armed); return () => { armed.cancelled = true; };
      },
      openChannel: async () => {
        const address = Buffer.alloc(16, ++counter).toString('base64url');
        const channel = fakeChannel(address); channels.push(channel); return channel;
      },
      putLink: async (body) => { puts.push(JSON.parse(body)); return respond(JSON.parse(body)); },
    },
  };
}
export const respondWith = (fixture) => () => ({ status: fixture.status, body: new Uint8Array(Buffer.from(JSON.stringify(fixture.body))) });
