// TEST BUILD ONLY (MSGR-15.9-DESKTOP): the launcher's file-backed test tone: a canonical PCM WAV (RIFF / fmt / data, 16-bit mono
// 48 kHz) of a pure sine, the format Chromium's file-backed fake audio capture (--use-file-for-fake-audio-capture) reads and loops.
import { writeFile } from 'node:fs/promises';

export function toneWav({ hz = 440, seconds = 4, rate = 48_000, amplitude = 0.5 } = {}) {
  const samples = Math.round(seconds * rate), data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * amplitude * 32767), i * 2);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVE', 8);
  head.write('fmt ', 12); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write('data', 36); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}
export const writeTone = (path, options) => writeFile(path, toneWav(options));
