// MSGR-18.6-DESKTOP AC6 "never log a nickname": the whole save / remove flow, an offline save (retained, sent on reconnect) and
// a failed emit, through the production nickname service and account-sync transport (fixtures/account-sync/harness.mjs), with
// every console method and every stdout / stderr write captured. The service's `log` port receives closed event names only.
// Control assertions make the capture non-vacuous: the log port DID see the flow's events, and the phone DID decrypt the canary.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createNicknames, nicknameEvents } from '../dist/main/nicknames.js';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { pairedHarness } from './fixtures/account-sync/harness.mjs';
import { alice } from './fixtures/account-sync/phone.mjs';

const NICK = 'Mars', CANARY = 'Quartzmoon';

test('MSGR-18.6 AC6 a nickname saved, removed, saved offline and failing is never in captured log output; the logger gets event names only', async () => {
  const h = await pairedHarness();
  const logged = [], consoled = [], events = [];
  const original = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
  const out = process.stdout.write, err = process.stderr.write;
  for (const k of Object.keys(original)) console[k] = (...args) => { consoled.push(args.map(String).join(' ')); };
  process.stdout.write = function (chunk, ...rest) { logged.push(String(chunk)); return out.call(this, chunk, ...rest); };
  process.stderr.write = function (chunk, ...rest) { logged.push(String(chunk)); return err.call(this, chunk, ...rest); };
  try {
    const ports = { store: () => h.store(), linked: () => true, listedChat: (r) => h.chats.listedChat(r), profileName: () => undefined,
      emit: (change) => h.account.emit(change), now: () => h.clock.now, log: (event, ...extra) => events.push([event, ...extra]) };
    const service = createNicknames(ports);
    const ref = h.chats.members().find((m) => m.row.kind === 'direct' && m.aci === alice).row.ref;
    assert.equal(await service.set(ref, NICK), 'saved');
    assert.equal(await service.set(ref, ''), 'removed');
    h.disconnect(); h.network.down = true;
    assert.equal(await service.set(ref, CANARY), 'saved', 'offline: applied here, retained for the next connect');
    h.network.down = false; await h.reconnect();
    // A failing emit (a stopped lane) and a refused input: the failure paths are where accidental logging hides.
    const failing = createNicknames({ ...ports, emit: async () => { throw new Error(`emit failed for ${NICK}`); } });
    assert.equal(await failing.set(ref, `${NICK}2`), 'unavailable');
    assert.equal(await service.set(ref, `${NICK}`.repeat(9)), 'refused');
    await service.settled(); await failing.settled(); await h.settled('nickname flows settled');
    // Controls: the capture saw the flow, and the canary really travelled (inside the ciphertext).
    assert.deepEqual(events.map((e) => e[0]), ['nickname.saved', 'nickname.removed', 'nickname.saved', 'nickname.unavailable', 'nickname.refused']);
    assert.ok(events.every((e) => e.length === 1 && nicknameEvents.includes(e[0])), 'event names only, no argument beside them');
    assert.ok((await h.phoneReads()).some((d) => d.includes(CANARY)), 'the offline nickname reached the phone after the reconnect');
    // The assertion: nothing logged anywhere carries a nickname (or the contact's aci).
    const everything = [...logged, ...consoled, ...events.flat()].join('\n');
    for (const secret of [NICK, CANARY, alice]) assert.equal(everything.includes(secret), false, `no log line carries ${secret}`);
    assert.deepEqual(consoled, [], 'the path never calls console at all');
    assert.equal(JSON.stringify(h.requests).includes(CANARY), false, 'only ciphertext reaches the relay');
    assert.deepEqual(await scanForSecrets(h.linked.s.dir, [CANARY]), [], 'the store holds only ciphertext');
  } finally {
    Object.assign(console, original); process.stdout.write = out; process.stderr.write = err;
    await h.cleanup();
  }
});
