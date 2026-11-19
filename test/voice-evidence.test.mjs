import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { digest, retained } from './fixtures/voice-notes/evidence.mjs';

test('voice provenance separates pending native observations from controlled fixture procedures', async () => {
  const doc = await readFile(new URL('../docs/evidence/voice-notes-msgr-14.24-desktop.md', import.meta.url), 'utf8');
  assert.match(doc, /input\/desktop-2026-10-23\/original-spec\.md/); assert.match(doc, /input\/desktop-2026-10-23\/coverage\.md/);
  assert.match(doc, /MSGR-14\.13-DESKTOP owns recording/); assert.match(doc, /unverified/);
  const pending = JSON.parse(await readFile(new URL('pending.json', retained), 'utf8'));
  assert.equal(pending.status, 'incomplete'); assert.equal(pending.observed, false);
  assert.ok(pending.pending.includes('real phone send')); assert.ok(pending.pending.includes('physical OS lock'));
});
test('when retained controlled output exists, it must name its cases, terminal status and current sources', async () => {
  const data = await readFile(new URL('cases.json', retained), 'utf8').catch((error) => { if (error.code === 'ENOENT') return null; throw error; });
  if (data === null) {
    const pending = JSON.parse(await readFile(new URL('pending.json', retained), 'utf8'));
    assert.equal(pending.observed, false, 'absence remains explicitly incomplete, never a passed runtime observation'); return;
  }
  const record = JSON.parse(data);
  assert.equal(record.sourceDigest, await digest()); assert.equal(record.code, 0); assert.equal(record.signal, null);
  assert.ok(record.cases.length >= 20); assert.match(record.evidenceLevel, /not AAC\/native/);
});
