// TEST BUILD ONLY (MSGR-14.11-DESKTOP): controlled viewer images beyond fixtures/attachments/exif-fixtures.mjs, built byte by
// byte with the same independent PNG chunk writer (real CRC-32), so every byte is named:
//   - widePng(width, height): an opaque RGB PNG whose pixel at (x, y) is [x & 255, y & 255, 128], wider than viewEdge so the
//     worker must box-filter it (its rendition's long edge is exactly viewEdge);
//   - interlacedPng(): the 8 x 4 metadata PNG with the IHDR interlace byte set (Adam7): image-decode.ts's named gap, so the
//     viewer has NO picture for it (`none`), never the original bytes.
import { deflateSync } from 'node:zlib';
import { chunk, pngFixture } from '../attachments/exif-fixtures.mjs';

const u32be = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const widePixel = (x, y) => [x & 255, y & 255, 128];
export function widePng(width = 2000, height = 10) {
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) Buffer.from(widePixel(x, y)).copy(raw, y * (1 + width * 3) + 1 + x * 3);
  return Buffer.concat([signature, chunk('IHDR', Buffer.concat([u32be(width), u32be(height), Buffer.from([8, 2, 0, 0, 0])])), chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))]);
}
export function interlacedPng() {
  const p = Buffer.from(pngFixture()), ihdrData = 8 + 8;
  p[ihdrData + 12] = 1;
  return Buffer.concat([p.subarray(0, 8), chunk('IHDR', p.subarray(ihdrData, ihdrData + 13)), p.subarray(8 + 12 + 13)]);
}
