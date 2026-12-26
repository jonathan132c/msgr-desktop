// MSGR-11.293-DESKTOP (review nits of MSGR-13.11): source-text pins only (no Electron, nothing imported from dist/ or test/layout/a11y.mjs, which
// imports electron). N1: the touchIds nit is DECLINED in a source comment where it applies, and the reasons it names are true; N2: the a11y.css
// header names its real link position; N3: CLAUDE.md's a11y.css entry names all three rules. R1-R4: no behavior beyond the comments changes.
// The pre-fix red run is retained as fixtures/a11y/retained/msgr-11-293-prefix-red.log (fixtures/a11y/prefix-red-msgr-11-293.mjs <base>).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const [probe, css, doc, html, workspace, tokens] = await Promise.all(['test/layout/a11y.mjs', 'src/renderer/a11y.css', 'CLAUDE.md',
  'src/renderer/index.html', 'src/renderer/workspace.css', 'src/renderer/tokens.css'].map(read));
const strip = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ').trim();
const links = [...html.matchAll(/<link rel="stylesheet" href="\.\/([a-z0-9-]+\.css)">/g)].map((m) => m[1]);
const entry = doc.split('\n').find((l) => /^\s+a11y\.css\s/.test(l)) ?? '';

test('MSGR-11.293 N1a nit 1 is declined in a source comment directly above touchIds, naming the ticket and the quiet buttons', () => {
  const lines = probe.split('\n');
  const at = lines.findIndex((l) => l.startsWith('export const touchIds'));
  assert.ok(at > 0, 'touchIds is declared');
  const above = lines.slice(Math.max(0, at - 12), at).join('\n');
  assert.match(above, /MSGR-11\.293/, 'the decline names the ticket');
  assert.match(above, /DECLINED/);
  assert.match(above, /quiet|\.msg-reply/, 'it names the controls it leaves out');
});

test('MSGR-11.293 N1b the decline\'s reasons are true: the quiet buttons take the 44 px token, the scale scan matches touch by id only', () => {
  assert.match(tokens, /--size-control: 44px;/);
  assert.match(workspace, /\.msg-delete, \.msg-reply \{[^}]*width: var\(--size-control\); height: var\(--size-control\)/);
  assert.match(probe, /touch: touch\.has\(el\.id\)/, 'scaleScan marks a touch control by its element id');
});

test('MSGR-11.293 N2a the a11y.css header no longer says it is linked LAST and names press.css as following it', () => {
  const header = css.slice(0, css.indexOf('*/'));
  assert.doesNotMatch(header, /Linked LAST/);
  assert.match(header.replace(/\s+/g, ' '), /just before press\.css/);
});

test('MSGR-11.293 N2b the header is true: index.html links a11y.css once, immediately before press.css, after workspace.css', () => {
  assert.deepEqual(links.slice(-2), ['a11y.css', 'press.css']);
  assert.equal(links.filter((l) => l === 'a11y.css').length, 1);
  assert.ok(links.indexOf('a11y.css') > links.indexOf('workspace.css'));
});

test('MSGR-11.293 N3 the CLAUDE.md a11y.css entry names the large-text list-head title truncation beside the other two rules', () => {
  assert.ok(entry, 'the a11y.css layout entry exists');
  assert.match(entry, /\.list-head h1/);
  assert.match(entry, /text-overflow: ellipsis/);
  assert.match(entry, /--ws-focus-ring/);
  assert.match(entry, /#typing\[data-out\]/);
  assert.match(entry, /MSGR-11\.293/);
});

test('MSGR-11.293 R1 a11y.css still holds exactly its three rules (comments stripped)', () => {
  assert.equal(strip(css), ':where(a[href], button, select, summary, [tabindex]:not([tabindex="-1"], input, textarea)):focus-visible { '
    + 'outline: var(--ws-focus-ring) solid var(--color-accent); outline-offset: var(--ws-focus-ring); } '
    + '@media (prefers-reduced-motion: reduce) { #typing[data-out] { animation: none; opacity: 0; } } '
    + '.list-head h1 { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }');
});

test('MSGR-11.293 R2 touchIds is still exactly the three design touch controls', () => {
  const body = probe.match(/export const touchIds = Object\.freeze\(\[([^\]]*)\]\)/)?.[1] ?? '';
  assert.deepEqual([...body.matchAll(/'([^']+)'/g)].map((m) => m[1]), ['new-message', 'conversation-search', 'composer-attach']);
});

test('MSGR-11.293 R3 a11yChecks still lists its five MSGR-13.11 checks in order', () => {
  const body = probe.match(/export const a11yChecks = Object\.freeze\(\[([\s\S]*?)\]\);/)?.[1] ?? '';
  const names = [...body.matchAll(/^\s*'(MSGR-13\.11 AC\d: .*?)'[,\]);]*$/gm)].map((m) => m[1]);
  const starts = ['MSGR-13.11 AC2: at the OS text sizes 16, 24 and 36 px', 'MSGR-13.11 AC2: at every text size and width every shown interactive control',
    'MSGR-13.11 AC2: with prefers-reduced-motion: reduce emulated', 'MSGR-13.11 AC1: a REAL Tab and Shift+Tab never leave', 'MSGR-13.11 AC1: REAL Tab presses reach every rail'];
  assert.equal(names.length, starts.length);
  starts.forEach((s, i) => assert.ok(names[i].startsWith(s), `check ${i + 1} starts "${s}"`));
});

test('MSGR-11.293 R4 index.html is untouched in effect: one a11y.css link and no inline style competing with it', () => {
  assert.equal(links.filter((l) => l === 'a11y.css').length, 1);
  assert.doesNotMatch(html, /<style[\s>]/);
});
