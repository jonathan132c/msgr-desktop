import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, rm, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { scanForSecrets } from './fixtures/fake-secret-store.mjs';
import { receivedVoiceFixture } from './fixtures/voice-notes/harness.mjs';

test('production receive/play creates no plaintext file or relay content; scanner first detects a planted canary', async () => {
  const f = await receivedVoiceFixture(), marker = 'voice-privacy-controlled-canary-1424';
  try {
    const dir = f.a.h.linked.s.dir, canary = join(dir, 'voice-scanner-canary');
    await writeFile(canary, marker); assert.equal((await scanForSecrets(dir, [marker])).length, 1); await rm(canary);
    const { row, chatRef, doc } = await f.receive(Buffer.from(marker));
    const before = await readdir(f.a.files);
    await f.call('voice.play', { chatRef, messageRef: row.messageRef }); await f.call('voice.pause', { messageRef: row.messageRef }); await f.call('voice.stop');
    assert.deepEqual(await readdir(f.a.files), before);
    assert.deepEqual(await scanForSecrets(dir, [marker, doc.attachments[0].key]), []);
    assert.equal(f.a.egress().includes(Buffer.from(marker)), false);
    assert.equal(f.a.dialogs.saves.length, 0);
    assert.ok(f.sink.hosts.every((h) => h.bytes.every((b) => b === 0)));
  } finally { await f.cleanup(); }
});
