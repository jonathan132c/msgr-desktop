// MSGR-33.11-DESKTOP AC9 (no log line carries message text, names or keys): the AC1-AC8 flows run with canary content (a message body, the
// peer's chat title, the peer's aci, the group key and aci) while console.* and process stdout / stderr are captured (the same capture the
// disband suite uses); none of them may appear. A source scan then finds no console.* call and no diagnostic log call in the new
// src/main/screenshot-*.ts modules or src/renderer/screenshot-lock.js. `npm run check` (typecheck, lint, build, every test) is the gate.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { captureLogs } from './fixtures/groups/disband.mjs';
import { bookClubKey, groupsFixture } from './fixtures/groups/state.mjs';
import { alice, bob, groupId } from './fixtures/messages/harness.mjs';

const T = 1_800_000_000_000;
const BODY = 'canary-body-7f3', TITLE = 'Alice Liddell';

test('MSGR-33.11 AC9: driving the switch, a received policy and lock, the lock feedback and the group flag writes nothing with a text, a name, an aci or a key to any log', async () => {
  const g = await groupsFixture();
  const logs = captureLogs();
  let chunks = [];
  try {
    const f = g.f, a1 = f.device(alice, 1), ref = await g.ref(TITLE), groupRef = await g.ref('Book club');
    await f.pairWith(a1);
    f.h.clock.now += 1000;
    await g.call('screenshots.set', { ref, on: true });
    await g.call('messages.send', { ref, text: BODY, quoteRef: '' });
    await g.settled('sent');
    await f.deliver([await f.frame(a1, { v: 1, kind: 'screenshotPolicy', timestamp: T, blockScreenshotters: true }, { timestamp: f.h.clock.now })]);
    await f.deliver([await f.frame(a1, { v: 1, kind: 'screenshotLock', timestamp: T, locked: true }, { timestamp: f.h.clock.now })]);
    await f.deliver([await f.frame(a1, { v: 1, kind: 'text', timestamp: T + 1, body: BODY, blockScreenshotters: true }, { timestamp: f.h.clock.now })]);
    await g.call('screenshots.status', { ref, open: '' }); await g.call('screenshots.status', { ref: groupRef, open: '' });
    g.groups.info(groupRef); await g.settled('group fetched');
    g.relay.groups.get(groupId).blockScreenshotters = true; g.relay.groups.get(groupId).revision += 1;
    g.advanceGroups(31_000); g.groups.info(groupRef); await g.settled('group changed');
    await g.call('screenshots.set', { ref: groupRef, on: false }); await g.settled('group set');
    await g.call('screenshots.set', { ref: 'f'.repeat(32), on: true });
    await assert.rejects(g.call('screenshots.set', { ref: 'nope', on: true }), /capability refused/);
    await g.call('messages.open', { chatRef: ref, messageRef: '' }); await g.call('search.run', { text: 'canary', chatRef: '' });
  } finally { chunks = logs.restore(); await g.cleanup(); }
  const everything = chunks.join('\n');
  for (const canary of [BODY, 'Alice', 'Liddell', alice, bob, groupId, bookClubKey.toString('base64'), bookClubKey.toString('hex'), 'Book club']) assert.equal(everything.includes(canary), false, `no log carries ${canary.slice(0, 12)}`);
});

test('MSGR-33.11 AC9: the new modules contain no console.* and no diagnostic log call', async () => {
  const dir = new URL('../src/main/', import.meta.url);
  const files = (await readdir(dir)).filter((name) => /^screenshot-.*\.ts$/.test(name));
  assert.ok(files.length >= 7,`the screenshot-*.ts modules exist (${files.length})`);
  for (const name of [...files.map((f) => new URL(f, dir)), new URL('../renderer/screenshot-lock.js', dir)]) {
    const text = await readFile(name, 'utf8');
    assert.doesNotMatch(text, /\bconsole\./, `${name.pathname.split('/').at(-1)}: no console.*`);
    assert.doesNotMatch(text, /createDiagnosticLog|startPrivateDiagnostics|\.log\(|\.recordCrash\(|d\.log\b/, `${name.pathname.split('/').at(-1)}: no diagnostic log call`);
  }
});
