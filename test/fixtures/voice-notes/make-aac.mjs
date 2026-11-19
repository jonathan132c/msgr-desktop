// Controller-run fixture producer. Synthesized tone, never a user's audio; actual AAC encoder output, never WAV-only proof.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const run = promisify(execFile), dir = new URL('./', import.meta.url), wav = new URL('.tone-source.wav', dir), out = new URL('received.m4a', dir);
const sampleRate = 48000, seconds = 12, frames = sampleRate * seconds, data = Buffer.alloc(44 + frames * 2);
data.write('RIFF'); data.writeUInt32LE(data.length - 8, 4); data.write('WAVEfmt ', 8); data.writeUInt32LE(16, 16);
data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22); data.writeUInt32LE(sampleRate, 24); data.writeUInt32LE(sampleRate * 2, 28);
data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34); data.write('data', 36); data.writeUInt32LE(frames * 2, 40);
for (let i = 0; i < frames; i++) data.writeInt16LE(Math.round(8192 * Math.sin(2 * Math.PI * 440 * i / sampleRate)), 44 + i * 2);
try {
  await rm(out, { force: true });
  await writeFile(wav, data);
  // Explicit encoder selection, bounded foreground child. Install no dependency and never substitute a WAV fixture.
  if (process.platform === 'darwin') await run('/usr/bin/afconvert', ['-f', 'm4af', '-d', 'aac', '-b', '64000', fileURLToPath(wav), fileURLToPath(out)], { timeout: 30000 });
  else await run('ffmpeg', ['-nostdin', '-y', '-i', fileURLToPath(wav), '-c:a', 'aac', '-b:a', '64k', fileURLToPath(out)], { timeout: 30000 });
  const bytes = await readFile(out); if (bytes.subarray(4, 8).toString() !== 'ftyp') throw new Error('AAC fixture refused');
  await mkdir(new URL('retained/', dir), { recursive: true });
  await writeFile(new URL('retained/fixture.json', dir), JSON.stringify({ schema: 'msgr-voice-fixture/1', status: 'generated',
    generator: process.platform === 'darwin' ? 'system afconvert AAC encoder' : 'ffmpeg AAC encoder', host: `${process.platform}-${process.arch}`,
    source: { kind: 'synthetic 440 Hz tone', sampleRate, seconds }, output: { file: 'received.m4a', contentType: 'audio/mp4', sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length },
    phoneInteroperability: 'incomplete: controlled producer, not a real phone send' }, null, 2) + '\n');
} finally { data.fill(0); await rm(wav, { force: true }); }
