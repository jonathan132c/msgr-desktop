// MSGR-14.13-DESKTOP named regression "the sent note plays in desktop playback": before this ticket, this computer's OWN sent
// voice note (audio/mp4, not view-once) was a plain attachment row (search-boundary.ts kind only for !outgoing), refused by
// the playback target (voice-boundary.ts findVoiceTarget !outgoing) and by attachments.voice() (record.outgoing -> none).
// Written ONLY against APIs that existed before the fix (the attachments relay, messages.list, voice.play), so
// fixtures/voice-record/prefix-red-msgr-14-13.mjs <base> runs it on the base tree: red there, green here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { outputFixture, receivedVoiceFixture, voiceClock } from './fixtures/voice-notes/harness.mjs';

test('MSGR-14.13 own note: a sent audio/mp4 note is a voice row and plays through desktop playback (the exact bytes, digest before decrypt)', async () => {
  const audio = await readFile(new URL('./fixtures/voice-notes/received.m4a', import.meta.url));
  const clock = voiceClock(), sink = outputFixture(clock), loaded = [];
  const output = (ended, failed) => { const host = sink.spawn(ended, failed), load = host.load; host.load = async (b) => { loaded.push(Buffer.from(b)); return load(b); }; return host; };
  const f = await receivedVoiceFixture({ clock, output });
  try {
    const chatRef = await f.a.f.ref('Alice Liddell');
    const sent = await f.a.relay(chatRef, 'voice.m4a', 'audio/mp4', audio);
    await f.a.settled('own note sent');
    assert.equal(sent.state, 'queued');
    const row = (await f.a.transcript('Alice Liddell')).find((m) => m.messageRef === sent.messageRef);
    assert.deepEqual([row.outgoing, row.kind], [true, 'voice'], 'the own note is a voice row (pre-fix: attachment)');
    const playing = await f.call('voice.play', { chatRef, messageRef: sent.messageRef });
    assert.deepEqual([playing.state, playing.messageRef], ['playing', sent.messageRef], 'pre-fix: refused');
    assert.ok(loaded[0]?.equals(audio), 'the isolated output got exactly the sent note');
  } finally { await f.cleanup(); }
});
