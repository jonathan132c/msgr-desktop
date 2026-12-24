// MSGR-16.8-DESKTOP: this computer's background-presence setting, ONE sealed per-computer record {format, enabled, openAtLogin} in the
// `inbox` namespace (src/main/background-state.ts): absent reads OFF / OFF, an off-schema record fails toward NO hidden process and NO login
// registration and is never overwritten, save() re-derives its input, a closed store reads OFF and refuses, and a re-composition over the
// same store reads the choice back (the opt-in persists).
import test from 'node:test';
import assert from 'node:assert/strict';
import { backgroundFormat, createBackgroundState } from '../dist/main/background-state.js';
import { RECORD, memoryStore } from './fixtures/background/harness.mjs';

const on = { format: backgroundFormat, enabled: true, openAtLogin: false };

test('MSGR-16.8 AC1 opt-in: an absent record reads OFF / OFF; a save persists exactly {format, enabled, openAtLogin} and a re-created state over the same store reads it back', async () => {
  const store = memoryStore(), a = createBackgroundState({ store: () => store });
  assert.deepEqual({ ...a.read() }, { enabled: false, openAtLogin: false, intact: true }, 'default: no hidden process, no login item');
  assert.equal(store.get(...RECORD), undefined, 'nothing is written by a read');
  assert.equal(await a.save({ enabled: true, openAtLogin: false }), true);
  assert.deepEqual(store.get(...RECORD), on, 'exactly the three keys, in order');
  assert.deepEqual(Object.keys(store.get(...RECORD)), ['format', 'enabled', 'openAtLogin']);
  const b = createBackgroundState({ store: () => store });
  assert.deepEqual({ ...b.read() }, { enabled: true, openAtLogin: false, intact: true }, 'the opt-in persists across a re-composition');
  assert.equal(await b.save({ enabled: true, openAtLogin: true }), true);
  assert.deepEqual({ ...createBackgroundState({ store: () => store }).read() }, { enabled: true, openAtLogin: true, intact: true });
});

test('MSGR-16.8 AC1 opt-in: an OFF-SCHEMA record reads OFF / OFF with intact: false, is NEVER overwritten, and a valid record is the control', async () => {
  const store = memoryStore(), state = createBackgroundState({ store: () => store });
  const bad = [{ format: 'msgr-background/2', enabled: true, openAtLogin: true }, { format: backgroundFormat, enabled: 'yes', openAtLogin: false }, { format: backgroundFormat, enabled: true },
    { format: backgroundFormat, enabled: true, openAtLogin: false, extra: 1 }, { enabled: true, openAtLogin: false, format: backgroundFormat }, 'on', null, []];
  for (const record of bad) {
    store.records.set('inbox/background', record);
    assert.deepEqual({ ...state.read() }, { enabled: false, openAtLogin: false, intact: false }, JSON.stringify(record));
    assert.equal(await state.save({ enabled: true, openAtLogin: true }), false, 'a corrupted record is never overwritten');
    assert.deepEqual(store.get(...RECORD), record);
  }
  store.records.set('inbox/background', on);
  assert.deepEqual({ ...state.read() }, { enabled: true, openAtLogin: false, intact: true }, 'control: a valid record reads as stored');
});

test('MSGR-16.8 AC1 opt-in: save() throws on anything but two booleans (nothing written); a closed store reads OFF and refuses, and a throwing store reads OFF / intact: false', async () => {
  const store = memoryStore(), state = createBackgroundState({ store: () => store });
  for (const bad of [{ enabled: 1, openAtLogin: false }, { enabled: true }, { enabled: true, openAtLogin: 'false' }, null, 'on', undefined]) await assert.rejects(state.save(bad), /background setting refused/, JSON.stringify(bad));
  assert.equal(store.get(...RECORD), undefined, 'refused writes leave no record');
  const closed = createBackgroundState({ store: () => null });
  assert.deepEqual({ ...closed.read() }, { enabled: false, openAtLogin: false, intact: true });
  assert.equal(await closed.save({ enabled: true, openAtLogin: false }), false);
  const broken = createBackgroundState({ store: () => ({ get: () => { throw new Error('unreadable'); }, put: async () => undefined }) });
  assert.deepEqual({ ...broken.read() }, { enabled: false, openAtLogin: false, intact: false }, 'an unreadable store fails toward no hidden process');
});

test('MSGR-16.8 AC1 opt-in: writes are serialized (the last save wins, none interleaved) and settled() waits for them', async () => {
  const store = memoryStore(), order = [], put = store.put;
  store.put = async (ns, id, value) => { order.push(`start:${value.enabled}`); await new Promise((r) => setImmediate(r)); await put(ns, id, value); order.push(`end:${value.enabled}`); };
  const state = createBackgroundState({ store: () => store });
  const first = state.save({ enabled: true, openAtLogin: false }), second = state.save({ enabled: false, openAtLogin: false });
  await state.settled(); await Promise.all([first, second]);
  assert.deepEqual(order, ['start:true', 'end:true', 'start:false', 'end:false']);
  assert.equal(store.get(...RECORD).enabled, false);
});
