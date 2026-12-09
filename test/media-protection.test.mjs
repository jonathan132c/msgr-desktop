// MSGR-14.20-DESKTOP AC2/AC3: the ONE window media protection (media-protection.ts) and its single-implementation and
// isolation pins. Each condition is proven ALONE (hidden, locked, unlinked), the restore transitions, and the source pins:
// only media-protection.ts computes the state, the thumbnail handler consults it, and the sanitizer/decoder load only in the
// isolated worker (never the main process's other modules or the renderer).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMediaProtection } from '../dist/main/media-protection.js';

const src = new URL('../src/', import.meta.url);
/** SHA-256 of src/main/media-protection.ts as MSGR-14.20-DESKTOP shipped it (f9fd38b), LF line ends. */
const protectionDigest = '87a625f2d11372b0eb8840f7e55e0be4eddf0e4bb4682aa0260a07735081f425';
const read = (path) => readFile(new URL(path, src), 'utf8');

test('shown, unlocked and linked: thumbnails may be revealed', () => {
  const p = createMediaProtection({ linked: () => true }, { hidden: false, locked: false });
  assert.deepEqual([p.revealAllowed(), p.reasons()], [true, { hidden: false, locked: false, unlinked: false }]);
});
test('hidden ALONE protects (minimized / hidden window), and show restores', () => {
  const p = createMediaProtection({ linked: () => true }, { hidden: false });
  const r0 = p.revision();
  p.windowHidden(true);
  assert.deepEqual([p.revealAllowed(), p.reasons()], [false, { hidden: true, locked: false, unlinked: false }]);
  p.windowHidden(false);
  assert.deepEqual([p.revealAllowed(), p.revision()], [true, r0 + 2], 'each change moves the revision');
});
test('locked ALONE protects (lock-screen), and unlock restores', () => {
  const p = createMediaProtection({ linked: () => true }, { hidden: false });
  p.screenLocked(true);
  assert.deepEqual([p.revealAllowed(), p.reasons()], [false, { hidden: false, locked: true, unlinked: false }]);
  p.screenLocked(false);
  assert.equal(p.revealAllowed(), true);
});
test('unlinked ALONE protects, read live from the linked port (no event of its own), and a relink restores', () => {
  let linked = true;
  const p = createMediaProtection({ linked: () => linked }, { hidden: false });
  linked = false;
  assert.deepEqual([p.revealAllowed(), p.reasons()], [false, { hidden: false, locked: false, unlinked: true }]);
  linked = true;
  assert.equal(p.revealAllowed(), true);
});
test('it fails toward protected: before the window was ever shown it counts as hidden; a linked port that throws or answers non-true is unlinked', () => {
  assert.equal(createMediaProtection({ linked: () => true }).revealAllowed(), false, 'hidden until shown');
  assert.equal(createMediaProtection({ linked: () => 'yes' }, { hidden: false }).revealAllowed(), false);
  assert.throws(() => createMediaProtection({ linked: () => { throw new Error('fixture: store gone'); } }, { hidden: false }).revealAllowed());
  const p = createMediaProtection({ linked: () => true }, { hidden: false });
  p.windowHidden('false');
  assert.equal(p.revealAllowed(), true, 'only a literal true sets a condition');
  p.screenLocked(1);
  assert.equal(p.revealAllowed(), true);
});

/** Every main-process / renderer / preload source file, subdirectories included (MSGR-20.3-DESKTOP: src/renderer/sounds/). */
async function sources() {
  const out = [];
  for (const dir of ['main/', 'renderer/', 'preload/']) {
    for (const f of await readdir(new URL(dir, src), { recursive: true, withFileTypes: true })) {
      if (!f.isFile()) continue;
      const rel = relative(fileURLToPath(new URL(dir, src)), join(f.parentPath, f.name)).split(sep).join('/');
      out.push({ path: `${dir}${rel}`, text: await read(`${dir}${rel}`) });
    }
  }
  return out;
}
test('single implementation: only media-protection.ts computes hidden/locked/unlinked, and the thumbnail handler takes it as its guard', async () => {
  const files = await sources();
  const computing = files.filter((f) => /revealAllowed\s*[:(]\s*\(?\)?\s*=>|function revealAllowed/.test(f.text)).map((f) => f.path);
  assert.deepEqual(computing, ['main/media-protection.ts']);
  const creating = files.filter((f) => /createMediaProtection\(/.test(f.text)).map((f) => f.path).sort();
  assert.deepEqual(creating, ['main/main.ts', 'main/media-protection.ts'], 'composed once, in main.ts');
  const boundary = await read('main/attachments-boundary.ts');
  assert.match(boundary, /import type \{ MediaProtection \} from '\.\/media-protection\.js'/);
  assert.match(boundary, /protection\(\)\.revealAllowed\(\)/, 'the handler consults revealAllowed()');
  // The hidden / locked signals are bound by media-protection.ts (bindWindow / bindScreenLock, driven over fakes in
  // test/media-isolation.test.mjs and on the real window + powerMonitor by the probe's media phase), wired once in main.ts.
  const own = await read('main/media-protection.ts');
  for (const signal of ["'hide'", "'minimize'", "'show'", "'restore'", "'closed'", "'lock-screen'", "'unlock-screen'"]) assert.ok(own.includes(signal), `media-protection.ts binds ${signal}`);
  const main = await read('main/main.ts');
  assert.match(main, /bindWindow\(mainWindow, protection\)/);
  assert.match(main, /bindScreenLock\(powerMonitor, protection\)/);
});
test('MSGR-14.11-DESKTOP: the image viewer REUSES the protection unchanged: its handler consults the same injected revealAllowed() before and after the decode, and media-protection.ts is byte-identical to the one MSGR-14.20-DESKTOP shipped', async () => {
  const boundary = await read('main/attachments-boundary.ts');
  const handler = boundary.slice(boundary.indexOf("'attachments.image':"), boundary.indexOf('    },', boundary.indexOf("'attachments.image':")));
  assert.equal([...handler.matchAll(/if \(!protection\(\)\.revealAllowed\(\)\) return noPixels\('protected'\);/g)].length, 2, 'before and after the decode');
  assert.ok(handler.indexOf('revealAllowed') < handler.indexOf('attachments().image('), 'consulted FIRST');
  assert.doesNotMatch(boundary, /windowHidden|screenLocked|reasons\(\)|linked\(\)/, 'the boundary computes no condition of its own');
  const own = await readFile(new URL('main/media-protection.ts', src));
  assert.equal(createHash('sha256').update(own.toString('utf8').replace(/\r\n/g, '\n')).digest('hex'), protectionDigest,
    'media-protection.ts is unchanged since MSGR-14.20-DESKTOP (a change to it is a change to the thumbnails\' protection too: review both)');
});
test('MSGR-14.12-DESKTOP: the inline GIF player REUSES the protection unchanged: attachments.animation consults the same injected revealAllowed() before and after the decode', async () => {
  const boundary = await read('main/attachments-boundary.ts');
  const handler = boundary.slice(boundary.indexOf("'attachments.animation':"), boundary.indexOf('    },', boundary.indexOf("'attachments.animation':")));
  assert.equal([...handler.matchAll(/if \(!protection\(\)\.revealAllowed\(\)\) return noFrames\('protected'\);/g)].length, 2, 'before and after the decode');
  assert.ok(handler.indexOf('revealAllowed') < handler.indexOf('attachments().animation('), 'consulted FIRST');
  // The player's main-process side opens and hands bytes on, but never parses or decodes an image itself.
  const player = await read('main/attachment-animation.ts');
  assert.doesNotMatch(player, /from '\.\/image-(?:decode|metadata|gif)\.js'|from 'node:zlib'/);
});
test('isolation: the sanitizers and the decoders are imported ONLY by the media worker; no main-process module, the preload or the renderer loads them', async () => {
  const files = await sources();
  const importing = (name) => files.filter((f) => new RegExp(`from '\\./${name}\\.js'`).test(f.text)).map((f) => f.path);
  assert.deepEqual(importing('image-metadata'), ['main/media-worker.ts']);
  assert.deepEqual(importing('image-decode'), ['main/media-worker.ts']);
  // MSGR-14.12-DESKTOP: the GIF sanitizer / frame decoder too.
  assert.deepEqual(importing('image-gif'), ['main/media-worker.ts']);
  assert.deepEqual(importing('media-worker'), [], 'the worker is forked by path, never imported');
  const main = await read('main/main.ts');
  assert.match(main, /utilityProcess\.fork\(/, 'main.ts forks it as a separate process');
  assert.match(main, /media-worker\.js/);
  // The worker gets no key, store, network or electron module.
  const worker = await read('main/media-worker.ts');
  assert.deepEqual(worker.match(/^import [^\n]+$/gm), ["import { decodeRendition, decodeThumbnail, thumbEdge, viewEdge } from './image-decode.js';",
    "import { animBudget, animEdge, gifFrames, gifRendition, isGif, sanitizeGif } from './image-gif.js';", "import { sanitizeImage } from './image-metadata.js';",
    // MSGR-14.16-DESKTOP: the link preview page parser (text only, imported nowhere else: test/link-preview-fetch.test.mjs).
    "import { parsePreviewHtml } from './link-preview-html.js';",
    "import { mediaProtocol, type MediaFramesReply, type MediaPreviewReply, type MediaReply, type MediaVideoReply, type MediaViewReply } from './media-decoder.js';",
    // MSGR-23.21-DESKTOP: the story video's container probe (metadata only, imported nowhere else, itself importing nothing).
    "import { probeVideo } from './video-meta.js';"]);
  assert.deepEqual(importing('link-preview-html'), ['main/media-worker.ts']);
  assert.equal(((await read('main/link-preview-html.ts')).match(/^import [^\n]+$/gm) ?? []).length, 0, 'the page parser imports nothing');
  assert.deepEqual(importing('video-meta'), ['main/media-worker.ts'], 'MSGR-23.21: only the worker reads a video container');
  assert.equal(((await read('main/video-meta.ts')).match(/^import [^\n]+$/gm) ?? []).length, 0, 'MSGR-23.21: the container probe imports nothing');
  // The main-process side never parses a container: story-media.ts asks the worker and keeps only its four-number answer.
  const storyMedia = await read('main/story-media.ts');
  assert.doesNotMatch((storyMedia.match(/^import [^\n]+$/gm) ?? []).join('\n'), /video-meta|image-(?:decode|metadata|gif)|node:zlib/, 'MSGR-23.21: story-media.ts imports no parser');
  assert.doesNotMatch(storyMedia.replace(/\/\*\*[\s\S]*?\*\//g, ''), /moov|mvhd|ftyp|inflateSync/, 'MSGR-23.21: story-media.ts never parses a video or an image');
  // MSGR-14.11-DESKTOP: the viewer's main-process side opens and hands bytes on, but never parses or decodes an image itself.
  const viewer = await read('main/attachment-viewer.ts');
  assert.doesNotMatch(viewer, /from '\.\/image-(?:decode|metadata)\.js'|from 'node:zlib'|inflateSync/);
  for (const f of ['image-metadata.ts', 'image-decode.ts', 'image-gif.ts', 'media-decoder.ts']) {
    const text = await read(`main/${f}`), imports = text.match(/^import [^\n]+$/gm) ?? [];
    assert.ok(imports.every((line) => /from 'node:zlib'/.test(line)), `${f} imports nothing but node:zlib (${imports.join(' | ')})`);
  }
});
