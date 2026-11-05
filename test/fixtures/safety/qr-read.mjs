// TEST BUILD ONLY (MSGR-15.2-DESKTOP): an independent reader for the version-6 / level-M QR the safety-number payload needs
// (100 base64 characters: byte mode fits version 6 at level M), written from ISO/IEC 18004 tables, NOT from src/main/qr.ts
// (the same reader test/link-capability.test.mjs uses for the link URI): function-module layout, format bits, unmasking,
// zigzag order, block de-interleave, a Reed-Solomon syndrome check over GF(256)/0x11D, and byte-mode parsing.
export function readQrV6(rows) {
  const size = rows.length, m = rows.map((r) => [...r].map((c) => c === '1'));
  if (size !== 41) throw new Error(`not version 6 (${size} modules)`);
  const isFunction = (x, y) => (x <= 8 && y <= 8) || (x >= size - 8 && y <= 8) || (x <= 8 && y >= size - 8) || x === 6 || y === 6
    || (x >= 32 && x <= 36 && y >= 32 && y <= 36);
  let format = 0;
  for (let i = 0; i < 8; i++) format |= (m[8][size - 1 - i] ? 1 : 0) << i;
  for (let i = 8; i < 15; i++) format |= (m[size - 15 + i][8] ? 1 : 0) << i;
  const data = (format ^ 0x5412) >>> 10, ecl = data >>> 3, mask = data & 7;
  const maskFn = [(x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
    (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0][mask];
  const bits = [];
  let up = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right = 5;
    for (let i = 0; i < size; i++) {
      const y = up ? size - 1 - i : i;
      for (const x of [right, right - 1]) if (!isFunction(x, y)) bits.push(m[y][x] !== maskFn(x, y));
    }
    up = !up;
  }
  const codewords = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) codewords.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | (b ? 1 : 0), 0));
  const exp = [], log = []; for (let i = 0, x = 1; i < 255; i++) { exp[i] = x; log[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
  const mul = (a, b) => (a === 0 || b === 0 ? 0 : exp[(log[a] + log[b]) % 255]);
  const blocks = [0, 1, 2, 3].map((b) => [...Array.from({ length: 27 }, (_, j) => codewords[j * 4 + b]),
    ...Array.from({ length: 16 }, (_, j) => codewords[108 + j * 4 + b])]);
  const syndromes = blocks.map((block) => Array.from({ length: 16 }, (_, i) => block.reduce((acc, c) => mul(acc, exp[i]) ^ c, 0)));
  const payload = blocks.flatMap((block) => block.slice(0, 27));
  const stream = payload.flatMap((byte) => Array.from({ length: 8 }, (_, i) => (byte >>> (7 - i)) & 1));
  const take = (n) => stream.splice(0, n).reduce((a, b) => (a << 1) | b, 0);
  const mode = take(4), count = take(8);
  const text = Buffer.from(Array.from({ length: count }, () => take(8))).toString('utf8');
  return { ecl, mode, text, rawBits: bits.length, syndromes };
}
