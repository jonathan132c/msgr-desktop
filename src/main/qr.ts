/**
 * QR Code Model 2 encoder (ISO/IEC 18004) for the link screen (MSGR-12.6-DESKTOP): byte mode, error-correction level
 * M, the smallest version 1-10 that fits, and the mask with the lowest standard penalty. It runs in the main process,
 * so the renderer only receives a module matrix to paint (no script library, no network, no data: URL). The QR carries
 * only the public link URI; it never encodes a secret.
 */
const eccPerBlock = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26];
const blocksPerVersion = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
export const maxVersion = 10;

const bit = (x: number, i: number) => ((x >>> i) & 1) !== 0;
function rawModules(ver: number): number {
  let result = (16 * ver + 128) * ver + 64;
  if (ver >= 2) { const n = Math.floor(ver / 7) + 2; result -= (25 * n - 10) * n - 55; if (ver >= 7) result -= 36; }
  return result;
}
const dataCodewords = (ver: number) => Math.floor(rawModules(ver) / 8) - (eccPerBlock[ver] ?? 0) * (blocksPerVersion[ver] ?? 0);
function gfMul(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11d); z ^= ((y >>> i) & 1) * x; }
  return z & 0xff;
}
function rsDivisor(degree: number): number[] {
  const result = new Array<number>(degree).fill(0); result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) { result[j] = gfMul(result[j] ?? 0, root); if (j + 1 < degree) result[j] = (result[j] ?? 0) ^ (result[j + 1] ?? 0); }
    root = gfMul(root, 0x02);
  }
  return result;
}
/** The Reed-Solomon remainder of `data` for `divisor` (exported for the codec tests' syndrome check). */
export function rsRemainder(data: readonly number[], divisor: readonly number[]): number[] {
  const result = new Array<number>(divisor.length).fill(0);
  for (const b of data) {
    const factor = b ^ (result.shift() ?? 0); result.push(0);
    divisor.forEach((coef, i) => { result[i] = (result[i] ?? 0) ^ gfMul(coef, factor); });
  }
  return result;
}
export const rsGenerator = rsDivisor;

function alignmentPositions(ver: number, size: number): number[] {
  if (ver === 1) return [];
  const n = Math.floor(ver / 7) + 2, step = Math.floor((ver * 8 + n * 3 + 5) / (n * 4 - 4)) * 2;
  const result = [6];
  for (let pos = size - 7; result.length < n; pos -= step) result.splice(1, 0, pos);
  return result;
}
const masks: ReadonlyArray<(x: number, y: number) => boolean> = [
  (x, y) => (x + y) % 2 === 0, (_x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0];

/** Format bits for level M (00) and `mask`, BCH-protected and XOR-masked. */
export function formatBits(mask: number): number {
  const data = (0 << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

export interface QrCode { readonly version: number; readonly size: number; readonly mask: number; readonly modules: readonly (readonly boolean[])[] }

/** Encodes `text` (UTF-8, byte mode, level M). Throws when it exceeds version 10. */
export function encodeQr(text: string): QrCode {
  const bytes = [...Buffer.from(text, 'utf8')];
  let ver = 1;
  const bitsFor = (v: number) => 4 + (v < 10 ? 8 : 16) + bytes.length * 8;
  while (ver <= maxVersion && bitsFor(ver) > dataCodewords(ver) * 8) ver++;
  if (ver > maxVersion) throw new Error('qr payload too long');
  const capacity = dataCodewords(ver) * 8, bits: number[] = [];
  const push = (value: number, len: number) => { for (let i = len - 1; i >= 0; i--) bits.push((value >>> i) & 1); };
  push(0b0100, 4); push(bytes.length, ver < 10 ? 8 : 16); for (const b of bytes) push(b, 8);
  push(0, Math.min(4, capacity - bits.length)); push(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < capacity; pad ^= 0xec ^ 0x11) push(pad, 8);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((acc, b) => (acc << 1) | b, 0));

  // Split into blocks, append Reed-Solomon ECC, interleave.
  const numBlocks = blocksPerVersion[ver] ?? 1, eccLen = eccPerBlock[ver] ?? 0, raw = Math.floor(rawModules(ver) / 8);
  const numShort = numBlocks - (raw % numBlocks), shortLen = Math.floor(raw / numBlocks), divisor = rsDivisor(eccLen);
  const blocks: number[][] = [];
  for (let i = 0, k = 0; i < numBlocks; i++) {
    const dat = data.slice(k, k + shortLen - eccLen + (i < numShort ? 0 : 1)); k += dat.length;
    const ecc = rsRemainder(dat, divisor);
    if (i < numShort) dat.push(0);
    blocks.push([...dat, ...ecc]);
  }
  const codewords: number[] = [];
  for (let i = 0; i < (blocks[0]?.length ?? 0); i++) {
    blocks.forEach((block, j) => { if (i !== shortLen - eccLen || j >= numShort) codewords.push(block[i] ?? 0); });
  }

  const size = ver * 4 + 17;
  const modules = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const set = (x: number, y: number, dark: boolean) => { const row = modules[y], f = fixed[y]; if (row && f) { row[x] = dark; f[x] = true; } };
  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]] as const) {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const x = cx + dx, y = cy + dy, dist = Math.max(Math.abs(dx), Math.abs(dy));
      if (x >= 0 && x < size && y >= 0 && y < size) set(x, y, dist !== 2 && dist !== 4);
    }
  }
  const align = alignmentPositions(ver, size), last = align.length - 1;
  align.forEach((ay, i) => align.forEach((ax, j) => {
    if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }));
  const drawFormat = (mask: number) => {
    const f = formatBits(mask);
    for (let i = 0; i <= 5; i++) set(8, i, bit(f, i));
    set(8, 7, bit(f, 6)); set(8, 8, bit(f, 7)); set(7, 8, bit(f, 8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(f, i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(f, i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(f, i));
    set(8, size - 8, true);
  };
  drawFormat(0);
  if (ver >= 7) {
    let rem = ver;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const v = (ver << 12) | rem;
    for (let i = 0; i < 18; i++) { const a = size - 11 + (i % 3), b = Math.floor(i / 3); set(a, b, bit(v, i)); set(b, a, bit(v, i)); }
  }
  // Codewords in the zigzag order, skipping function modules.
  let n = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) for (let j = 0; j < 2; j++) {
      const x = right - j, upward = ((right + 1) & 2) === 0, y = upward ? size - 1 - vert : vert;
      const row = modules[y];
      if (row && !fixed[y]?.[x] && n < codewords.length * 8) { row[x] = bit(codewords[n >>> 3] ?? 0, 7 - (n & 7)); n++; }
    }
  }
  const applyMask = (mask: number) => {
    const fn = masks[mask];
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const row = modules[y];
      if (row && fn && !fixed[y]?.[x] && fn(x, y)) row[x] = !row[x];
    }
  };
  let best = 0, bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    applyMask(mask); drawFormat(mask);
    const score = penalty(modules);
    if (score < bestScore) { best = mask; bestScore = score; }
    applyMask(mask);
  }
  applyMask(best); drawFormat(best);
  return Object.freeze({ version: ver, size, mask: best, modules: modules.map((row) => Object.freeze([...row])) });
}

/** The standard four-rule penalty (runs, 2x2 blocks, finder-like patterns, dark balance). */
function penalty(m: readonly (readonly boolean[])[]): number {
  const size = m.length, at = (x: number, y: number) => m[y]?.[x] === true;
  let score = 0, dark = 0;
  const finder = [true, false, true, true, true, false, true];
  const lines = (horizontal: boolean) => Array.from({ length: size }, (_, i) =>
    Array.from({ length: size }, (_v, j) => (horizontal ? at(j, i) : at(i, j))));
  for (const line of [...lines(true), ...lines(false)]) {
    let run = 1;
    for (let i = 1; i <= size; i++) {
      if (i < size && line[i] === line[i - 1]) { run++; continue; }
      if (run >= 5) score += run - 2;
      run = 1;
    }
    for (let i = 0; i + 7 <= size; i++) {
      if (!finder.every((v, k) => line[i + k] === v)) continue;
      const before = i >= 4 && [1, 2, 3, 4].every((k) => line[i - k] === false);
      const after = i + 11 <= size && [7, 8, 9, 10].every((k) => line[i + k] === false);
      if (before || after) score += 40;
    }
  }
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    if (at(x, y)) dark++;
    if (x + 1 < size && y + 1 < size && at(x, y) === at(x + 1, y) && at(x, y) === at(x, y + 1) && at(x, y) === at(x + 1, y + 1)) score += 3;
  }
  const total = size * size;
  score += Math.floor(Math.abs(dark * 20 - total * 10) / total) * 10;
  return score;
}

/** The matrix as rows of '1' (dark) / '0' (light) joined by '/', the form the link capability carries. */
export const qrRows = (qr: QrCode): string => qr.modules.map((row) => row.map((d) => (d ? '1' : '0')).join('')).join('/');
