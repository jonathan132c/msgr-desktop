// MSGR-14.3-DESKTOP through the production UI: the verbatim ui.js + chats.js + search.js + transcript.js + compose.js +
// typing.js (+ multichat.js) in one vm context (fixtures/chats/chats-ui.mjs `composer: true, typing: true`), answered through
// the production dispatcher by the REAL message path with the typing service (fixtures/messages/harness.mjs `typing: true`,
// real libsignal peers). Each wait is on the effect's own signal: #typing data-polls per answered typing.status, the
// harness's settled() per send, the chat list / transcript / columns signals. The renderer's timers run only on tick().
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createChatLayout } from '../dist/main/chat-layout.js';
import { chatLayoutBoundary } from '../dist/main/chat-layout-boundary.js';
import { dispatchCapability } from '../dist/main/security.js';
import { canonical, events } from './fixtures/account-sync/phone.mjs';
import { loadChatsUi } from './fixtures/chats/chats-ui.mjs';
import { alice, entrypoint, messagesFixture } from './fixtures/messages/harness.mjs';
import { textDoc } from './fixtures/messages/peers.mjs';

const ALICE = 'Alice Liddell', SELF = 'Note to Self';
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const typingDoc = (action, timestamp) => ({ v: 1, kind: 'typing', action, timestamp });

/** The production UI over `f` (multichat adds the production chat-layout service, as main.ts composes it). */
async function typingUi(f, { multichat = false } = {}) {
  const layout = createChatLayout({ store: () => f.h.store(), linked: () => true, rows: () => f.h.chats.rows().map((r) => r.ref) });
  const extra = multichat ? chatLayoutBoundary(() => layout) : {};
  const bridge = (channel, payload) => (Object.hasOwn(extra, channel)
    ? dispatchCapability(extra, { senderUrl: entrypoint, entrypoint, channel, payload: JSON.parse(JSON.stringify(payload)) })
    : f.call(channel, JSON.parse(JSON.stringify(payload))));
  const view = await loadChatsUi(bridge, { search: true, composer: true, typing: true, multichat });
  assert.ok(view.typingLoaded, 'typing.js ran');
  await view.rendered(1);
  const row = view.by('typing'), field = view.by('composer-field');
  const polls = () => Number(row.dataset.polls ?? 0);
  /** One more answered typing.status (fires the renderer's armed timers once). */
  const poll = async (name) => { const n = polls(); view.tick(); await view.until(() => polls() > n, name); };
  const open = async (title) => { const n = polls(); view.row(title).click(); await view.until(() => polls() > n, `${title} opened`); };
  const type = (text) => { field.value = text; field.dispatch('input'); };
  const asked = () => view.calls.filter((c) => c.channel === 'typing.set').map((c) => JSON.parse(c.payload));
  return { view, row, field, poll, open, type, asked, layout };
}

test('AC1 the indicator shows in the ACTIVE chat only, with the design\'s phrase, and goes the moment another chat opens', async () => {
  const f = await messagesFixture({ typing: true });
  try {
    const u = await typingUi(f), a1 = f.device(alice, 1);
    await f.pairWith(a1);
    await u.open(ALICE);
    assert.deepEqual(u.view.showTyping(), { hidden: true, text: '', live: null, state: 'idle', ref: '' }, 'pre-fix red anchor: nothing yet');
    await f.deliver([await f.frame(a1, typingDoc('started', f.h.clock.now))]);
    await u.poll('typing shown');
    const aliceRef = await f.ref(ALICE);
    assert.deepEqual(u.view.showTyping(), { hidden: false, text: `${ALICE} is typing`, live: `${ALICE} is typing`, state: 'typing', ref: aliceRef });
    // Another chat: cleared at once (before its own answer), and its answer keeps it cleared.
    const n = Number(u.row.dataset.polls);
    u.view.row(SELF).click();
    assert.equal(u.row.hidden, true, 'hidden synchronously on the switch');
    await u.view.until(() => Number(u.row.dataset.polls) > n, 'Note to Self answered');
    await u.poll('Note to Self polled');
    assert.deepEqual(u.view.showTyping(), { hidden: true, text: '', live: null, state: 'idle', ref: '' });
    await u.open(ALICE);
    assert.equal(u.view.showTyping().text, `${ALICE} is typing`, 'back in Alice\'s chat it shows again');
  } finally { await f.cleanup(); }
});

test('AC1 multi-chat: a preview column never shows the indicator; it follows the chat into the active column', async () => {
  const f = await messagesFixture({ typing: true });
  try {
    const u = await typingUi(f, { multichat: true }), a1 = f.device(alice, 1), v = u.view;
    await v.until(() => v.columns.dataset.state !== undefined, 'layout restored');
    await f.pairWith(a1);
    await u.open(ALICE);
    v.by('multi-toggle').click();
    const selfRef = await f.ref(SELF), aliceRef = await f.ref(ALICE);
    const plus = v.by('chat-row-adds').children.find((s) => s.dataset.row === selfRef)?.children[0];
    assert.ok(plus && !plus.hidden, 'Note to Self has a +N button');
    const n = Number(u.row.dataset.polls); plus.click();
    await f.deliver([await f.frame(a1, typingDoc('started', f.h.clock.now))]);
    await v.until(() => Number(u.row.dataset.polls) > n, 'the new active column answered');
    await u.poll('polled with Alice in a preview');
    const preview = v.columns.children.find((c) => c !== v.conversation && c.dataset.ref === aliceRef);
    assert.ok(preview, 'Alice is a preview column');
    const inPreview = (node) => node.children.some((c) => c.id === 'typing' || inPreview(c));
    assert.equal(inPreview(preview), false, 'no typing row in the preview column');
    assert.deepEqual([u.row.hidden, u.row.dataset.ref], [true, ''], 'the active (Note to Self) column shows nothing for Alice');
    // Activating Alice's column hands it the active conversation, and the indicator with it.
    const m = Number(u.row.dataset.polls); preview.dispatch('click');
    await v.until(() => Number(u.row.dataset.polls) > m && u.row.dataset.ref === aliceRef, 'Alice active again');
    assert.deepEqual([u.row.hidden, u.view.showTyping().live], [false, `${ALICE} is typing`]);
    await f.settled('layout saves');
    await u.layout.settled();
  } finally { await f.cleanup(); }
});

test('AC2 screen readers ANNOUNCE one phrase: an always-present live region whose text changes once per phrase, never re-announced by repeated answers', async () => {
  const f = await messagesFixture({ typing: true });
  try {
    const u = await typingUi(f), a1 = f.device(alice, 1), live = u.view.by('typing-live');
    // What the fixture's screen-reader model announces from any live region about typing (a content change in the tree).
    const typingAnnounced = () => u.view.announced.filter((a) => a.region === 'typing-live' || a.region === 'typing').map((a) => a.text);
    const statusRegions = (node) => (['status', 'alert'].includes(node.getAttribute?.('role')) || node.getAttribute?.('aria-live') ? [node.id] : []).concat(...node.children.map(statusRegions));
    await f.pairWith(a1);
    await u.open(ALICE);
    assert.deepEqual([live.getAttribute('role'), live.getAttribute('aria-live'), live.getAttribute('aria-atomic'), live.hidden], ['status', 'polite', 'true', false],
      'the region is a polite status region, present and in the tree BEFORE the phrase arrives');
    await f.deliver([await f.frame(a1, typingDoc('started', f.h.clock.now))]);
    await u.poll('shown');
    for (let i = 0; i < 3; i++) await u.poll(`repeat ${i}`);
    assert.deepEqual(typingAnnounced(), [`${ALICE} is typing`], 'pre-fix red: an aria-label on a re-shown region announced nothing; now exactly ONE phrase across four identical answers');
    assert.equal(u.row.dataset.phrases, '1');
    // A click on the chat already open neither empties nor rewrites the region.
    await u.open(ALICE);
    assert.deepEqual([typingAnnounced(), u.row.dataset.phrases, live.textContent], [[`${ALICE} is typing`], '1', `${ALICE} is typing`],
      'pre-fix red: re-clicking the open chat emptied the region and announced the phrase a second time');
    // The visible row is hidden from the tree, so the phrase is not read twice; the conversation has ONE typing status region.
    const [text, dots] = u.row.children;
    assert.deepEqual([u.row.getAttribute('aria-hidden'), u.row.getAttribute('role'), u.row.getAttribute('aria-label')], ['true', null, null], 'the visual row is not a second region');
    assert.deepEqual([text.getAttribute('aria-hidden'), dots.getAttribute('aria-hidden'), dots.children.length], ['true', 'true', 3], 'the visible text and the three dots are hidden from the tree');
    assert.deepEqual(statusRegions(u.view.conversation).filter((id) => id === 'typing-live' || id === 'typing'), ['typing-live']);
    await f.deliver([await f.frame(a1, typingDoc('stopped', f.h.clock.now))]);
    await u.poll('stopped');
    assert.deepEqual([u.row.hidden, live.hidden, live.textContent], [true, false, ''], 'the phrase goes with the row; the region stays in the tree');
    assert.deepEqual(typingAnnounced(), [`${ALICE} is typing`], 'emptying the region announces nothing');
    // Dated after the stop (MSGR-14.17-DESKTOP: a start not newer than the sender's last stop is ignored).
    await f.deliver([await f.frame(a1, typingDoc('started', f.h.clock.now + 1), { timestamp: f.h.clock.now + 1 })]);
    await u.poll('again');
    assert.deepEqual(typingAnnounced(), [`${ALICE} is typing`, `${ALICE} is typing`], 'a new start is one new announcement');
    assert.equal(u.row.dataset.phrases, '2');
  } finally { await f.cleanup(); }
});

test('AC1/AC2 typing in the composer sends through typing.set only while the synced switch is on (renderer -> dispatcher -> wire)', async () => {
  const f = await messagesFixture({ typing: true });
  try {
    const u = await typingUi(f), T = f.h.clock.now, delivered = () => f.puts(alice).filter((p) => p.status === 200).length;
    await u.open(ALICE);
    u.type('h'); u.type('he');
    await u.view.until(() => u.asked().length === 1, 'one report'); await f.settled('started');
    assert.deepEqual(u.asked().map((a) => a.active), [true], 'two keystrokes inside one report window cost ONE typing.set');
    // The window closes: its last change is reported once, re-arming the main process's idle stop.
    u.view.tick(); await u.view.until(() => u.asked().length === 2, 'trailing report'); await f.settled('re-armed');
    assert.deepEqual(u.asked().map((a) => a.active), [true, true]);
    assert.equal(delivered(), 1, 'one started for two keystrokes');
    assert.deepEqual((await f.reads(f.device(alice, 1))).map((d) => d.text), [canonical(typingDoc('started', T))]);
    u.type(''); await u.view.until(() => u.asked().length === 3, 'emptied'); await f.settled('stopped');
    assert.equal(delivered(), 2, 'emptying the field stopped it');
    // Off: the same keystrokes report, but nothing leaves.
    await f.h.phoneSends([events.privacySync(T + 1, { typingIndicators: false })]); await f.settled('off');
    f.advance(10_000);
    u.type('again'); await u.view.until(() => u.asked().length === 4, 'reported'); await f.settled('suppressed');
    assert.equal(delivered(), 2, 'no signal left with typing disabled');
  } finally { await f.cleanup(); }
});

// MSGR-21.3-DESKTOP: the peer's text arriving while their typing row shows. typing.js's own poll hides the row once the main
// process ended the indicator; that answer is held here (the row is still showing when the text is re-derived), so what is
// asserted is search.js's order: #typing data-out BEFORE the row is inserted, the bubble delayed by the 140 ms typing-out.
test('MSGR-21.3 AC2 the typing row leaves first: #typing carries data-out before the incoming row is inserted, and that bubble waits 140 ms', async () => {
  const f = await messagesFixture({ typing: true });
  try {
    let hold = null;
    const call = (channel, payload) => f.call(channel, JSON.parse(JSON.stringify(payload)));
    const view = await loadChatsUi((channel, payload) => (channel === 'typing.status' && hold !== null ? hold.then(() => call(channel, payload)) : call(channel, payload)),
      { search: true, composer: true, typing: true });
    await view.rendered(1);
    const row = view.by('typing'), t = view.by('transcript'), a1 = f.device(alice, 1);
    const polls = () => Number(row.dataset.polls ?? 0);
    await f.pairWith(a1);
    let n = polls(); view.row(ALICE).click(); await view.until(() => polls() > n, 'Alice opened');
    await view.until(() => t.dataset.position === 'newest' && t.dataset.live === 'true', 'the live window settled at the newest');
    await f.deliver([await f.frame(a1, typingDoc('started', f.h.clock.now))]);
    n = polls(); view.tick(); await view.until(() => polls() > n, 'typing shown');
    assert.deepEqual([row.hidden, row.dataset.state], [false, 'typing']);
    // What the transcript held at the moment data-out was written.
    const atOut = [], inner = row.dataset;
    row.dataset = new Proxy(inner, { set: (d, k, v) => { if (k === 'out') atOut.push(t.children.map((c) => c.dataset.messageRef)); d[k] = v; return true; } });
    let release = null; hold = new Promise((resolve) => { release = resolve; });
    await f.deliver([await f.frame(a1, textDoc(f.h.clock.now, 'here it is'))]); await f.settled('received');
    const before = Number(t.dataset.refreshed ?? 0);
    view.tick(); await view.until(() => Number(t.dataset.refreshed ?? 0) > before, 'the re-derive showed the text');
    const arrived = t.children.at(-1), ref = arrived.dataset.messageRef;
    assert.deepEqual([arrived.className, arrived.children[0].children[0].textContent], ['msg', 'here it is']);
    assert.equal(row.dataset.out, 'true', 'the typing row plays typing-out');
    assert.ok(atOut.length === 1 && !atOut[0].includes(ref), 'data-out was written before the new row was in the transcript');
    assert.deepEqual([arrived.dataset.arrived, arrived.dataset.arriveDelay], ['true', '140ms'], 'the row (and its bubble) waits for the typing-out');
    // typing.js then hides the row (its own poll), and the next re-derive drops data-out, so a later phrase shows again.
    hold = null; release();
    await view.until(() => row.hidden === true, 'typing.js hid the row');
    await view.until(() => view.timers.length > 0, 'polls armed'); view.tick();
    await view.until(() => row.dataset.out === undefined, 'data-out dropped once the row hid');
  } finally { await f.cleanup(); }
});

test('AC2 reduced motion stops the shimmer and the dots but keeps the row and its phrase; values are the design export\'s', async () => {
  const css = await read('src/renderer/workspace.css'), html = await read('src/renderer/index.html'), design = await read('design/exports/Desktop.dc.html');
  const rule = (source, selector) => source.match(new RegExp(`(?:^|\\n|\\})\\s*${selector.replace(/[.()-]/g, '\\$&')} \\{([^}]*)\\}`))?.[1] ?? '';
  const reduced = css.match(/@media \(prefers-reduced-motion: reduce\) \{\n([\s\S]*?)\n\}/)?.[1] ?? '';
  // Motion is on by default ...
  assert.match(rule(css, '.typing-text'), /animation: typing-shimmer var\(--ws-typing-shimmer-time\) linear infinite/);
  assert.match(rule(css, '.typing-dot'), /animation: typing-bounce var\(--ws-typing-bounce-time\) ease-in-out infinite/);
  assert.match(css, /@keyframes typing-shimmer \{ from \{ background-position: 100% 0; \} to \{ background-position: -50% 0; \} \}/);
  assert.match(css, /@keyframes typing-bounce \{ 0%, 60%, 100% \{ transform: translateY\(0\); opacity: var\(--ws-typing-dim\); \} 30% \{ transform: translateY\(var\(--ws-typing-bounce\)\); opacity: 1; \} \}/);
  // ... and reduce stops exactly the motion: no animation, plain muted text, still dots, nothing hidden.
  assert.match(rule(reduced, '.typing-text'), /animation: none; color: var\(--color-muted\); background: none;/);
  assert.match(rule(reduced, '.typing-dot'), /animation: none; opacity: var\(--ws-typing-still\);/);
  assert.doesNotMatch(reduced, /display|visibility|\.typing \{|\.typing-dots|content:/, 'the row and the phrase stay under reduced motion');
  // The named values are the design export's own (design/exports/Desktop.dc.html).
  for (const [name, value, ref] of [['--ws-typing-shimmer-time', '1.8s', 'typing-shimmer 1.8s linear infinite'], ['--ws-typing-bounce-time', '1.2s', 'typing-bounce 1.2s ease-in-out infinite'],
    ['--ws-typing-delay', '0.15s', 'animation-delay:.15s'], ['--ws-typing-bounce', '-4px', 'translateY(-4px)'], ['--ws-typing-shimmer-size', '250% 100%', 'background-size:250% 100%'],
    ['--ws-typing-dot', '4px', 'width:4px;height:4px'], ['--ws-typing-still', '0.8', 'animation:none;opacity:.8'], ['--ws-typing-height', '18px', 'height: 18px']]) {
    assert.match(css, new RegExp(`${name}: ${value.replace(/[.()]/g, '\\$&')};`), name);
    assert.ok(design.includes(ref), `the design export carries ${ref}`);
  }
  assert.ok(design.includes('@media (prefers-reduced-motion: reduce){.typing-text{animation:none;color:var(--muted);background:none}.typing-dot{animation:none;opacity:.8}}'));
  // The markup: the always-present polite live region for the phrase, then the design's row (aria-hidden, as are its text
  // and three dots), loaded with typing.js; the live region is clipped, never display:none or hidden.
  assert.ok(html.includes('<p id="typing-live" class="typing-live" role="status" aria-live="polite" aria-atomic="true"></p>\n<div id="typing"'));
  assert.match(rule(css, '.typing-live'), /position: absolute;[^}]*overflow: hidden; clip-path: inset\(50%\);/);
  assert.doesNotMatch(rule(css, '.typing-live'), /display|visibility/);
  assert.ok(html.includes('<div id="typing" class="typing" aria-hidden="true" hidden><span id="typing-text" class="typing-text" aria-hidden="true"></span><span class="typing-dots" aria-hidden="true"><span class="typing-dot"></span><span class="typing-dot"></span><span class="typing-dot"></span></span></div>'));
  assert.ok(html.indexOf('src="./compose.js"') < html.indexOf('src="./typing.js"'));
  assert.ok(html.indexOf('id="transcript"') < html.indexOf('id="typing"') && html.indexOf('id="typing"') < html.indexOf('id="composer"'), 'between the transcript and the composer');
});

test('AC2 reduced motion survives the cascade: no rule outside the reduce block re-animates the typing text or dots over it', async () => {
  const css = (await read('src/renderer/workspace.css')).replace(/\/\*[\s\S]*?\*\//g, '');
  // (ids, classes/attributes/pseudo-classes, types) as one number; a :not() argument is counted too (an over-estimate: stricter).
  const specificity = (s) => (s.match(/#[\w-]+/g) ?? []).length * 1e6 + (s.replace(/::[\w-]+/g, '').match(/\.[\w-]+|\[[^\]]*\]|:[\w-]+/g) ?? []).length * 1e3
    + (s.replace(/\[[^\]]*\]|\([^)]*\)/g, '').match(/(?:^|[\s>+~])[a-z][\w-]*/gi) ?? []).length;
  /** Every selector outside the reduce block that animates .typing-text / .typing-dot and would beat the block's own rule. */
  const overriders = (source) => {
    const block = /@media \(prefers-reduced-motion: reduce\) \{\n[\s\S]*?\n\}/.exec(source);
    assert.ok(block, 'the reduce block');
    const end = block.index + block[0].length, rules = [...source.matchAll(/(?:^|\n|\})\s*([^{}@]+?) \{([^}]*)\}/g)];
    // Where the selector starts (a rule right after the block matches with the block's own closing brace as its prefix).
    const at = (m) => m.index + m[0].indexOf(m[1]);
    const inBlock = (m) => at(m) > block.index && at(m) < end, selectors = (m) => m[1].split(',').map((s) => s.trim());
    const out = [];
    for (const target of ['typing-text', 'typing-dot']) {
      const own = rules.filter((m) => inBlock(m) && selectors(m).includes(`.${target}`));
      assert.ok(own.length === 1 && /animation: none;/.test(own[0][2]) && !/!important/.test(own[0][2]), `the reduce block stops .${target}`);
      for (const m of rules.filter((r) => !inBlock(r) && /(?:^|[;\s])animation(?:-name)?:\s*(?!none\b)\S/.test(r[2]))) {
        for (const s of selectors(m).filter((x) => new RegExp(`\\.${target}(?![\\w-])`).test(x))) {
          const spec = specificity(s), floor = specificity(`.${target}`);
          if (/!important/.test(m[2]) || spec > floor || (spec === floor && at(m) > block.index)) out.push(s);
        }
      }
    }
    return out;
  };
  assert.deepEqual(overriders(css), [], 'nothing re-animates the typing row under prefers-reduced-motion');
  // The check is not vacuous: a later or more specific animating rule IS caught (pre-fix, the first-block regex passed these).
  for (const [extra, caught] of [['.workspace .typing-text { animation: typing-shimmer 1s linear infinite; }', '.workspace .typing-text'],
    ['.typing-dot:nth-child(2) { animation: typing-bounce 1s ease-in-out infinite; }', '.typing-dot:nth-child(2)'],
    ['.typing-text { animation: typing-shimmer 1s linear infinite; }', '.typing-text']]) {
    assert.deepEqual(overriders(`${css}\n${extra}\n`), [caught], extra);
  }
  // ... including a rule placed right after the block's closing brace.
  const afterBlock = css.replace(/(@media \(prefers-reduced-motion: reduce\) \{\n[\s\S]*?\n\})/, '$1\n.typing-dot:nth-child(2) { animation: typing-bounce 1s ease-in-out infinite; }');
  assert.deepEqual(overriders(afterBlock), ['.typing-dot:nth-child(2)'], 'a rule directly after the reduce block');
});

test('AC1 a hidden typing row keeps its box (the transcript never jumps) and runs no unseen animation; the live region stays outside it', async () => {
  const css = (await read('src/renderer/workspace.css')).replace(/\/\*[\s\S]*?\*\//g, ''), html = await read('src/renderer/index.html');
  const declarations = (selector) => [...css.matchAll(/(?:^|\n|\})\s*([^{}@]+?) \{([^}]*)\}/g)]
    .filter((m) => m[1].split(',').map((s) => s.trim()).includes(selector)).map((m) => ({ at: m.index, body: m[2] }));
  // The workspace-wide rule hides any [hidden] node with display:none !important (specificity 0,2,0) ...
  const general = declarations('.workspace [hidden]');
  assert.ok(general.some((d) => /display: none !important/.test(d.body)), 'the workspace-wide [hidden] rule');
  // ... so the typing row's own rule must win by specificity (0,4,0) AND importance, keeping its flex box only invisible,
  // and only in an open chat: with none selected the hidden row takes no box, so the "Select a chat" prompt stays centred.
  const own = declarations('.workspace[data-selected] .typing[hidden]');
  assert.equal(own.length, 1, 'pre-fix red anchor: a plain `.typing[hidden]` loses to the !important workspace rule and collapses the row');
  assert.match(own[0].body, /display: flex !important; visibility: hidden;/);
  assert.deepEqual(declarations('.workspace .typing[hidden]'), [], 'pre-fix red anchor: an unscoped override kept an invisible box with no chat open');
  for (const selector of ['.typing', '.typing[hidden]', '.workspace .typing', '.workspace[data-selected] .typing[hidden]']) {
    for (const d of declarations(selector)) assert.doesNotMatch(d.body, /display: none|height: 0/, `${selector} never collapses the row`);
  }
  // visibility:hidden does not stop an animation (display:none did): the hidden row's shimmer and dots stop.
  const still = declarations('.typing[hidden] .typing-text');
  assert.ok(still.length === 1 && declarations('.typing[hidden] .typing-dot').some((d) => d.at === still[0].at) && /animation: none;/.test(still[0].body),
    'the hidden row animates nothing');
  // The phrase region is the row's sibling, so the row's visibility never hides the announcement.
  assert.ok(html.includes('<p id="typing-live" class="typing-live" role="status" aria-live="polite" aria-atomic="true"></p>\n<div id="typing"'));
});
