// TEST BUILD ONLY (MSGR-6.11-DESKTOP): the broken-candidate guard proof for the guarantees of test/group-author-ui.test.mjs that are
// green on the base by construction (the AC2 negatives, the preview-column kind, the in-place refresh, R1-R7): a test that passes
// against a renderer WITHOUT its guarantee pins nothing. `node test/fixtures/transcript/broken-candidate-msgr-6-11.mjs` (after
// npm run build) copies src/renderer into a fresh os.tmpdir() directory (never inside the checkout: the size scanner reads untracked
// files), removes exactly ONE guarantee per candidate behind a verbatim-match guard (it throws when the production text moved, so a
// refactor cannot turn a candidate into a silent no-op), runs the NAMED tests with MSGR_RENDERER_SRC=<copy> (the renderer-source seam
// of fixtures/chats/chats-ui.mjs) and requires each to go RED; then it runs the whole suite on the production source and requires
// it GREEN. Writes test/fixtures/transcript/retained/msgr-6-11-broken-candidate.log. Not part of `npm run check`; retained once.
//   Named gap: a system row's author line has no candidate: search-boundary.ts gives it sender '' and search.js returns systemRow()
//   before any author code, so the AC2 system negative holds structurally (and by the '' rule, candidate C3).
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = new URL('../../../', import.meta.url), cwd = fileURLToPath(root), suite = 'test/group-author-ui.test.mjs';
const swap = (file, from, to) => ({ file, from, to });
const candidates = [
  { id: 'C1 group gate dropped (every chat draws an author)', swaps: [swap('search.js', "rowFor(chat)?.dataset.kind === 'group'", 'true'), swap('search.js', "rowFor(chatRef)?.dataset.kind === 'group'", 'true')],
    red: ['AC2 a direct chat and Note to Self', 'AC3 a group preview column'] },
  { id: 'C2 outgoing guard dropped (an own group bubble draws "You")', swaps: [swap('search.js', "name = on && m.outgoing !== true ? str(m.sender) : ''", "name = on ? str(m.sender) : ''")],
    red: ['AC2 an own bubble'] },
  { id: "C3 '' sender guard dropped (an empty line is drawn)", swaps: [swap('search.js', "if (name === '') { a?.remove(); return a !== null; }", 'if (!on || m.outgoing === true) { a?.remove(); return a !== null; }')],
    red: ["AC2 / AC3 a sender who is no participant"] },
  { id: 'C4 lead() without msg-author (text / file index shifted)', swaps: [swap('search.js', "['msg-author', 'msg-quote', 'msg-preview'].includes(box.children[o]?.className)", "['msg-quote', 'msg-preview'].includes(box.children[o]?.className)")],
    red: ['AC4 R1 ', 'AC1 group attachment and voice'] },
  { id: 'C5 reconcile no longer repaints the author in place', swaps: [swap('search.js', 'if (paintAuthor(box, m, group)) changed = true;', '')],
    red: ["AC2 / AC3 a sender who is no participant", "AC3 a member's profile name change", 'AC3 a changed synced username', 'R7 '] },
  { id: 'C6 toasts.js drops the column\'s ref (the active chat\'s kind decides)', swaps: [swap('toasts.js', 'reconcile(answers, log, ref)', 'reconcile(answers, log)')], red: ['AC3 a group preview column'] },
  { id: 'C7 quote.js textOf no longer skips the author line', swaps: [swap('quote.js', " && c.className !== 'msg-author'", '')], red: ['AC4 R2 '] },
  { id: 'C8a preview.js textOf no longer skips the author line', swaps: [swap('preview.js', " && c.className !== 'msg-author'", '')], red: ['AC4 R3 '] },
  { id: 'C8b preview.js inserts the card before the author line', swaps: [swap('preview.js', "['msg-author', 'msg-quote'].includes(box.children[at]?.className)", "['msg-quote'].includes(box.children[at]?.className)")], red: ['AC4 R3 '] },
  { id: 'C9 reconcile inserts a new quote at children[0] (before the author)', swaps: [swap('search.js', "box.children[box.children[0]?.className === 'msg-author' ? 1 : 0] ?? null", 'box.children[0] ?? null')], red: ['R7 '] },
  { id: 'C10 bubble() no longer paints the author (a built row has none)', swaps: [swap('search.js', 'paintReactions(box, node, m); paintAuthor(box, m, group);', 'paintReactions(box, node, m);')],
    red: ['AC1 group text bubbles', 'AC4 the bubble'] },
  { id: 'C11 a navigated window is built without the group kind', swaps: [swap('search.js', 'bubble(m, i === newest, group)))', 'bubble(m, i === newest)))')], red: ['AC1 a navigated window'] },
];
const literal = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** The renderer copy with `candidate`'s guarantee removed; throws when a swap's production text is not found exactly once. */
async function broken(candidate) {
  const dir = await mkdtemp(`${tmpdir()}/msgr-6-11-broken-`);
  await cp(new URL('src/renderer/', root), `${dir}/renderer`, { recursive: true });
  for (const { file, from, to } of candidate.swaps) {
    const path = `${dir}/renderer/${file}`, source = await readFile(path, 'utf8'), found = source.split(from).length - 1;
    if (found !== 1) throw new Error(`broken candidate ${candidate.id}: expected the production text in ${file} once, found ${found}: ${from}`);
    await writeFile(path, source.replace(from, () => to));
  }
  return dir;
}
const run = (src, args) => {
  const env = { ...process.env, MSGR_RENDERER_SRC: src }; delete env.NODE_TEST_CONTEXT; if (!src) delete env.MSGR_RENDERER_SRC;
  return spawnSync(process.execPath, ['--test', '--test-reporter=spec', ...args, suite], { cwd, env, encoding: 'utf8', timeout: 900_000, maxBuffer: 16 * 1024 * 1024 });
};
// The spec reporter prints one `✔` / `✖ name (12.3ms)` line per test (a failing one again under "failing tests:"): durations are
// dropped so the retained log is stable, and the names deduplicated.
const tap = (run) => [...new Set((run.stdout ?? '').replaceAll(cwd, './').split('\n').filter((l) => /^[✔✖] .+ \([\d.]+ms\)$|^ℹ (tests|pass|fail) /.test(l)).map((l) => l.replace(/ \([\d.]+ms\)$/, '')))];
const redOf = (run) => [...new Set([...(run.stdout ?? '').matchAll(/^✖ (.+) \([\d.]+ms\)$/gm)].map((m) => m[1]))];

const lines = [`# MSGR-6.11-DESKTOP broken-candidate guard proof: one guarantee removed per candidate from a tmpdir copy of src/renderer (MSGR_RENDERER_SRC), the named tests run`,
  `# Node ${process.versions.node} on ${process.platform}-${process.arch}; each named test must be RED, the production run GREEN`];
for (const candidate of candidates) {
  const dir = await broken(candidate);
  try {
    const result = run(`${dir}/renderer`, candidate.red.flatMap((name) => ['--test-name-pattern', literal(name)]));
    const red = redOf(result);
    for (const name of candidate.red) {
      if (!red.some((r) => r.includes(name))) throw new Error(`${candidate.id}: "${name}" stayed green, so it pins nothing\n${tap(result).join('\n')}\n${(result.stdout ?? '').slice(-3000)}\n${(result.stderr ?? '').slice(-2000)}`);
    }
    lines.push(`## ${candidate.id}: exit ${result.status}; red: ${red.join(' | ')}`, ...tap(result));
  } finally { await rm(dir, { recursive: true, force: true }); }
}
const production = run('', []);
const productionRed = redOf(production);
if (production.status !== 0 || productionRed.length !== 0) throw new Error(`production run is not green: ${productionRed.join('; ')}`);
lines.push(`## production (no candidate): exit ${production.status}; red: none`, ...tap(production));
await mkdir(new URL('retained/', import.meta.url), { recursive: true });
await writeFile(new URL('retained/msgr-6-11-broken-candidate.log', import.meta.url), `${lines.join('\n')}\n`);
process.stdout.write(`${candidates.length} candidates red as named; production green; wrote test/fixtures/transcript/retained/msgr-6-11-broken-candidate.log\n`);
