// MSGR-23.20-DESKTOP (renderer; tests named MSGR-23.20): New story through the PRODUCTION story-compose.js over the shipped markup,
// with the production dispatcher, stories-boundary.ts and stories-post.ts behind the bridge (fixtures/stories/story-compose-ui.mjs).
// Element presence, text, attributes and focus are asserted here; the dialog's MEASURED geometry and colours (390 px, the scrim,
// the 440 px canvas painted #1F5F8B, the 700-character cap typed into the real field) are test/workspace-layout.test.mjs's, read
// from the Electron layout report (test/layout/story-compose.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { decodePeerDocument } from '../dist/main/messages-codec.js';
import { loadComposeUi } from './fixtures/stories/story-compose-ui.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const note = "Couldn't post. Check your connection.";
const opened = async (from = 'stories-mine', options) => { const ui = await loadComposeUi(options); ui.click(ui.by(from)); await ui.idle('opened'); return ui; };
const textOf = (ui, cls) => ui.dom.all(ui.by('story-compose')).find((n) => n.className === cls)?.textContent;

test('MSGR-23.20 AC6: the My story card and the 44 px New story button beside Story settings open the dialog on a trusted click only; the subtitle and Send to / footer copy', async () => {
  const ui = await loadComposeUi();
  const mine = ui.by('stories-mine'), compose = ui.by('stories-compose');
  assert.equal(mine.tagName, 'BUTTON'); assert.equal(compose.tagName, 'BUTTON');
  assert.equal(compose.getAttribute('aria-label'), 'New story');
  assert.equal(compose.parentNode, ui.by('stories-settings').parentNode, 'beside Story settings in the list head');
  assert.equal(ui.dom.all(ui.by('stories')).find((n) => n.className === 'stories-mine-sub').textContent, 'Click to add · seen by people in your chats');
  ui.click(mine, { untrusted: true }); ui.click(compose, { untrusted: true });
  assert.equal(ui.by('story-compose').hidden, true, 'a script-made click opens nothing');
  for (const from of [mine, compose]) {
    ui.click(from);
    assert.equal(ui.by('story-compose').hidden, false); assert.equal(ui.by('story-compose').dataset.state, 'open');
    assert.equal(ui.document.activeElement, ui.by('story-text'), 'focus goes to the text area');
    ui.key('Escape');
    assert.equal(ui.by('story-compose').hidden, true);
  }
  const panel = ui.by('story-compose').children[0];
  assert.deepEqual([panel.getAttribute('role'), panel.getAttribute('aria-modal'), panel.getAttribute('aria-label')], ['dialog', 'true', 'New story']);
  assert.equal(textOf(ui, 'story-audience-name'), 'My story'); assert.equal(textOf(ui, 'story-audience-sub'), 'Everyone you have a chat with');
  assert.equal(ui.by('story-audience-mine').getAttribute('aria-checked'), 'true', 'My story is selected by default');
  assert.equal(textOf(ui, 'story-send-title'), 'Send to');
  assert.equal(textOf(ui, 'story-compose-hint'), 'Visible for 24 hours. Viewers can reply privately.');
  assert.equal(ui.by('story-post').textContent, 'Post');
  // MSGR-23.21-DESKTOP: the Text / Photo / Video control ships (it was absent here until this piece): three role=tab buttons, Text selected.
  assert.deepEqual(ui.dom.all(ui.by('story-compose')).filter((n) => n.getAttribute('role') === 'tab').map((n) => [n.textContent, n.getAttribute('aria-selected')]),
    [['Text', 'true'], ['Photo', 'false'], ['Video', 'false']]);
  const html = await read('src/renderer/index.html');
  assert.doesNotMatch(html, /phase 2|Post from your phone/i, 'the phase-2 copy is gone');
});

test('MSGR-23.20 AC2: Font style clicked three times goes body, mono, display', async () => {
  const ui = await opened();
  assert.equal(ui.by('story-canvas').dataset.font, 'display', 'display is the default');
  for (const want of ['body', 'mono', 'display']) { ui.click(ui.by('story-font')); assert.equal(ui.by('story-canvas').dataset.font, want); }
  ui.click(ui.by('story-font'), { untrusted: true });
  assert.equal(ui.by('story-canvas').dataset.font, 'display', 'a script-made click changes nothing');
  // MSGR-11.240-DESKTOP nit 4: the accessible name now also names the selected font (was the bare 'Font style').
  assert.equal(ui.by('story-font').getAttribute('aria-label'), 'Font style: Display'); assert.equal(ui.by('story-font').textContent, 'Aa');
});

test('MSGR-11.240 N3: editing the story after a failed post clears the "Couldn\'t post" note', async () => {
  const ui = await opened('stories-compose', { answers: ['retry'] });
  ui.type('Moving day is Sunday.'); ui.click(ui.by('story-post')); await ui.idle('refused');
  assert.equal(ui.by('story-compose').dataset.state, 'failed'); assert.equal(ui.by('story-compose-note').textContent, note, 'control: the failed post shows the note');
  ui.type('Moving day is Sunday. Edited');
  assert.equal(ui.by('story-compose-note').textContent, '', 'the edit clears the note'); assert.equal(ui.by('story-compose').dataset.state, 'open');
  assert.equal(ui.by('story-text').value, 'Moving day is Sunday. Edited', 'the text is kept');
});

test('MSGR-11.240 N4: Font style names the selected font to assistive tech, in step with the canvas, and resets on reopen', async () => {
  const ui = await opened();
  const label = () => ui.by('story-font').getAttribute('aria-label');
  assert.equal(label(), 'Font style: Display');
  for (const [word, font] of [['Body', 'body'], ['Mono', 'mono'], ['Display', 'display']]) {
    ui.click(ui.by('story-font'));
    assert.equal(label(), `Font style: ${word}`); assert.equal(ui.by('story-canvas').dataset.font, font);
  }
  ui.click(ui.by('story-font'), { untrusted: true });
  assert.equal(label(), 'Font style: Display', 'a script-made click changes neither the label'); assert.equal(ui.by('story-canvas').dataset.font, 'display', '...nor the font');
  ui.click(ui.by('story-font')); assert.equal(label(), 'Font style: Body');
  ui.key('Escape'); assert.equal(ui.by('story-compose').hidden, true);
  ui.click(ui.by('stories-mine')); assert.equal(ui.by('story-compose').hidden, false);
  assert.equal(label(), 'Font style: Display', 'reopening resets the label with the font'); assert.equal(ui.by('story-canvas').dataset.font, 'display');
  assert.equal(ui.by('story-font').textContent, 'Aa', 'the visible text stays Aa');
  assert.match(await read('src/renderer/index.html'), /id="story-font"[^>]*aria-label="Font style: Display"/, 'the markup matches the default before the script runs');
});

test('MSGR-23.20 AC2: Ocean chosen with the arrow keys colours the canvas #1F5F8B and the posted document says background "#1F5F8B"', async () => {
  const ui = await opened();
  const [moss, ocean] = ui.swatches();
  assert.equal(ui.by('story-backgrounds').getAttribute('role'), 'radiogroup'); assert.equal(ui.by('story-backgrounds').getAttribute('aria-label'), 'Background colour');
  // The renderer holds swatch WORDS only; story-compose.css paints each word's wire colour (measured #1F5F8B in workspace-layout).
  assert.deepEqual(ui.swatches().map((s) => [s.getAttribute('aria-label'), s.dataset.swatch]),
    [['Moss', 'moss'], ['Ocean', 'ocean'], ['Plum', 'plum'], ['Clay', 'clay'], ['Ink', 'ink'], ['Rose', 'rose']]);
  assert.equal(moss.getAttribute('aria-checked'), 'true'); assert.equal(ui.by('story-canvas').dataset.background, 'moss', 'Moss is the default');
  moss.focus(); ui.key('ArrowRight');
  assert.deepEqual([ocean.getAttribute('aria-checked'), ocean.getAttribute('tabindex'), moss.getAttribute('aria-checked'), moss.getAttribute('tabindex')], ['true', '0', 'false', '-1']);
  assert.equal(ui.document.activeElement, ocean); assert.equal(ui.by('story-canvas').dataset.background, 'ocean');
  ui.key('ArrowLeft'); ui.key('ArrowLeft');
  assert.equal(ui.by('story-canvas').dataset.background, 'rose', 'the selection wraps');
  ui.key('Home'); ui.key('ArrowDown');
  assert.equal(ui.by('story-canvas').dataset.background, 'ocean');
  ui.type('Rally at noon'); ui.click(ui.by('story-post')); await ui.idle('posted');
  assert.equal(ui.posts().length, 1); assert.equal(ui.posts()[0].payload.background, 'ocean');
  assert.equal(decodePeerDocument(ui.docs[0]).text.background, '#1F5F8B', 'the document the main process sealed says Ocean');
});

test('MSGR-23.20 AC3: the empty text area shows "Type something" and is capped at 700 characters; a non-https link says "Use an https link" with no chip; an https link shows the chip', async () => {
  const ui = await opened();
  assert.equal(ui.by('story-text').getAttribute('placeholder'), 'Type something'); assert.equal(ui.by('story-text').getAttribute('maxlength'), '700');
  assert.equal(ui.by('story-text').getAttribute('aria-label'), 'Story text');
  assert.equal(ui.by('story-link').getAttribute('aria-label'), 'Add link');
  ui.click(ui.by('story-link'));
  assert.equal(ui.by('story-link-form').hidden, false); assert.equal(ui.document.activeElement, ui.by('story-link-input'));
  ui.by('story-link-input').value = 'http://example.org'; ui.click(ui.by('story-link-add'));
  assert.equal(ui.by('story-link-note').textContent, 'Use an https link'); assert.equal(ui.by('story-link-chip').hidden, true, 'no chip');
  ui.type('With a link?'); ui.click(ui.by('story-post')); await ui.idle('posted without link');
  assert.equal(ui.posts()[0].payload.link, '', 'a refused link is never sent');
  ui.click(ui.by('stories-mine')); ui.click(ui.by('story-link'));
  ui.by('story-link-input').value = 'https://example.org/rally'; ui.key('Enter');
  assert.equal(ui.by('story-link-chip').hidden, false); assert.equal(ui.by('story-link-chip-text').textContent, 'https://example.org/rally');
  assert.equal(ui.by('story-link-note').textContent, ''); assert.equal(ui.by('story-link-form').hidden, true);
  ui.type('Rally'); ui.click(ui.by('story-post')); await ui.idle('posted with link');
  assert.equal(ui.posts()[1].payload.link, 'https://example.org/rally'); assert.equal(decodePeerDocument(ui.docs[1]).link, 'https://example.org/rally');
});

test('MSGR-23.20 AC4: Post is disabled while the text is blank, and Ctrl+Enter then posts nothing', async () => {
  const ui = await opened();
  assert.equal(ui.by('story-post').disabled, true);
  ui.type('   \n '); assert.equal(ui.by('story-post').disabled, true, 'whitespace only is blank');
  ui.key('Enter', { ctrlKey: true }); await ui.idle('blank ctrl+enter');
  assert.equal(ui.posts().length, 0);
  ui.type('x'); assert.equal(ui.by('story-post').disabled, false);
});

test('MSGR-23.20 AC4: with typed text a trusted Ctrl+Enter posts once, a trusted Cmd+Enter posts once, a script-made one never', async () => {
  for (const modifier of ['ctrlKey', 'metaKey']) {
    const ui = await opened();
    ui.type('Hello'); ui.key('Enter', { [modifier]: true, isTrusted: false }); await ui.idle('untrusted');
    assert.equal(ui.posts().length, 0, `${modifier}: untrusted`);
    ui.key('Enter', { [modifier]: true }); await ui.idle(modifier);
    assert.equal(ui.posts().length, 1, modifier); assert.equal(ui.posts()[0].payload.text, 'Hello');
    assert.equal(ui.by('story-compose').hidden, true, 'posted: closed');
  }
});

test('MSGR-23.20 AC4: typed text then Escape, or Cancel, asks "Discard this story?" with Discard and Keep editing, posting nothing; Keep editing keeps the text', async () => {
  for (const close of ['escape', 'cancel']) {
    const ui = await opened();
    ui.type('Draft story');
    if (close === 'escape') ui.key('Escape'); else ui.click(ui.by('story-compose-cancel'));
    assert.equal(ui.by('story-discard').hidden, false, close); assert.equal(ui.by('story-compose').hidden, false);
    assert.equal(ui.by('story-discard-title').textContent, 'Discard this story?');
    assert.deepEqual([ui.by('story-discard-confirm').textContent, ui.by('story-discard-keep').textContent], ['Discard', 'Keep editing']);
    assert.equal(ui.document.activeElement, ui.by('story-discard-keep'));
    ui.click(ui.by('story-discard-keep'));
    assert.equal(ui.by('story-discard').hidden, true); assert.equal(ui.document.activeElement, ui.by('story-text'));
    assert.equal(ui.by('story-text').value, 'Draft story', 'the text is intact');
    assert.equal(ui.posts().length, 0);
  }
  const ui = await opened('stories-mine');
  ui.click(ui.by('story-link')); ui.by('story-link-input').value = 'https://example.org'; ui.click(ui.by('story-link-add'));
  ui.key('Escape');
  assert.equal(ui.by('story-discard').hidden, false, 'a link alone is content too');
});

test('MSGR-23.20 AC4: Tab never leaves the dialog: the last control wraps to the first and back, in the compose dialog and in the discard confirm', async () => {
  const ui = await opened();
  ui.type('Hello');
  const inside = () => ui.by('story-compose').contains(ui.document.activeElement);
  ui.by('story-post').focus(); ui.key('Tab');
  assert.equal(ui.document.activeElement, ui.by('story-compose-cancel')); assert.ok(inside());
  ui.key('Tab', { shiftKey: true });
  assert.equal(ui.document.activeElement, ui.by('story-post')); assert.ok(inside());
  ui.key('Escape');
  ui.by('story-discard-confirm').focus(); ui.key('Tab');
  assert.equal(ui.document.activeElement, ui.by('story-discard-keep'));
  ui.key('Tab', { shiftKey: true });
  assert.equal(ui.document.activeElement, ui.by('story-discard-confirm')); assert.ok(inside());
});

test('MSGR-23.20 AC4: after a click on the scrim or the panel background left focus on the page body, Tab still lands inside the dialog and Escape still closes it', async () => {
  const ui = await opened();
  const inside = () => ui.by('story-compose').contains(ui.document.activeElement);
  // A press on a non-focusable part of the dialog (or the scrim) blurs the focused control: keydown then targets <body>.
  const blur = () => { ui.document.activeElement = ui.document.body; };
  blur(); ui.key('Tab');
  assert.equal(ui.document.activeElement, ui.by('story-compose-cancel'), 'Tab from the body goes to the first control'); assert.ok(inside());
  ui.type('Draft'); blur(); ui.key('Tab', { shiftKey: true });
  assert.ok(inside(), 'Shift+Tab from the body stays inside');
  blur(); ui.key('Escape');
  assert.equal(ui.by('story-discard').hidden, false, 'Escape from the body asks to discard'); assert.equal(ui.document.activeElement, ui.by('story-discard-keep'));
  blur(); ui.key('Tab');
  assert.equal(ui.document.activeElement, ui.by('story-discard-keep'), 'the confirm on top keeps Tab');
  blur(); ui.key('Escape');
  assert.equal(ui.by('story-discard').hidden, true); assert.equal(ui.document.activeElement, ui.by('story-text'));
  ui.type(''); blur(); ui.key('Escape');
  assert.equal(ui.by('story-compose').hidden, true, 'Escape from the body closes the empty dialog');
  assert.equal(ui.document.activeElement, ui.by('stories-mine'));
  blur(); ui.key('Tab');
  assert.equal(ui.document.activeElement, ui.document.body, 'closed: a key on the body is left alone');
});

test('MSGR-23.20 AC3: a refused link is announced (the note is an alert, the field aria-invalid) and the mark clears once a link is added', async () => {
  const ui = await opened();
  assert.equal(ui.by('story-link-note').getAttribute('role'), 'alert');
  ui.click(ui.by('story-link'));
  ui.by('story-link-input').value = 'http://example.org'; ui.key('Enter');
  assert.equal(ui.by('story-link-note').textContent, 'Use an https link'); assert.equal(ui.by('story-link-input').getAttribute('aria-invalid'), 'true');
  ui.by('story-link-input').value = 'https://example.org'; ui.key('Enter');
  assert.equal(ui.by('story-link-input').getAttribute('aria-invalid'), null);
  ui.click(ui.by('story-link')); ui.by('story-link-input').value = 'ftp://x'; ui.key('Enter');
  ui.key('Escape'); ui.click(ui.by('story-discard-confirm'));
  ui.click(ui.by('stories-mine')); assert.equal(ui.by('story-link-input').getAttribute('aria-invalid'), null, 'a reset clears it');
});

test('MSGR-23.20 AC6: the canvas keeps its text clear of the tool row and the link chip (the text area\'s block margin past both, the canvas padding as designed)', async () => {
  const css = (await read('src/renderer/story-compose.css')).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /--sc-canvas-clear: calc\(var\(--sc-tool-inset\) \+ var\(--sc-tool\) \+ var\(--sc-tool-gap\) - var\(--sc-canvas-pad\)\);/);
  assert.match(css, /\.story-canvas \{[^}]*padding: var\(--sc-canvas-pad\);/, 'the canvas keeps the design of record\'s 28 px padding');
  const text = css.match(/\.story-text-input \{[^}]*\}/)?.[0] ?? '';
  assert.match(text, /max-height: calc\(100% - 2 \* var\(--sc-canvas-clear\)\);/);
  assert.match(text, /margin: var\(--sc-canvas-clear\) 0;/);
  assert.match(text, /overflow-y: auto;/);
  assert.match(text, /field-sizing: content;/);
});

test('MSGR-23.20 AC4: closing returns focus to the opener: Discard and Escape with no content, from the My story card and from New story', async () => {
  for (const from of ['stories-mine', 'stories-compose']) {
    const ui = await opened(from);
    ui.type('Draft'); ui.key('Escape'); ui.click(ui.by('story-discard-confirm'));
    assert.equal(ui.by('story-compose').hidden, true); assert.equal(ui.document.activeElement, ui.by(from), `Discard -> ${from}`);
    ui.click(ui.by(from));
    assert.equal(ui.by('story-text').value, '', 'Discard cleared the story');
    ui.key('Escape');
    assert.equal(ui.by('story-compose').hidden, true); assert.equal(ui.document.activeElement, ui.by(from), `Escape with no content -> ${from}`);
    ui.click(ui.by(from)); ui.click(ui.by('story-compose-cancel'));
    assert.equal(ui.document.activeElement, ui.by(from), `Cancel with no content -> ${from}`);
  }
});

test('MSGR-23.20 AC5: a refused post keeps the dialog open with the text intact and shows the note; the accepted retry closes it and returns focus', async () => {
  const ui = await opened('stories-compose', { answers: ['retry'] });
  ui.type('Moving day is Sunday.'); ui.click(ui.by('story-post'));
  assert.equal(ui.by('story-compose').dataset.state, 'posting'); assert.equal(ui.by('story-compose').getAttribute('aria-busy'), 'true');
  ui.click(ui.by('story-post')); // a second post while one is in flight
  await ui.idle('refused');
  assert.equal(ui.posts().length, 1, 'one post in flight at a time');
  assert.equal(ui.by('story-compose').hidden, false); assert.equal(ui.by('story-compose').dataset.state, 'failed');
  assert.equal(ui.by('story-text').value, 'Moving day is Sunday.'); assert.equal(ui.by('story-compose-note').textContent, note);
  assert.equal(ui.by('story-compose').getAttribute('aria-busy'), null);
  ui.click(ui.by('story-post')); await ui.idle('accepted');
  assert.equal(ui.by('story-compose').hidden, true); assert.equal(ui.by('story-compose-note').textContent, '');
  assert.equal(ui.document.activeElement, ui.by('stories-compose'));
  assert.equal(ui.by('story-compose').dataset.posts, '2');
  assert.equal(ui.sends[0].timestamp, ui.sends[1].timestamp, 'the identical retry is the same post');
});

test('MSGR-23.20 AC7: story-compose.js holds no filesystem, network or storage authority; its bridge calls are the story channels; without the bridge nothing throws', async () => {
  const source = await read('src/renderer/story-compose.js');
  assert.doesNotMatch(source, /fetch\(|XMLHttpRequest|WebSocket|EventSource|require\(|import\(|localStorage|sessionStorage|indexedDB|sendBeacon|innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/);
  // MSGR-23.22-DESKTOP: the five custom-list channels join stories.post, in source order (none reads storage or the network either).
  assert.deepEqual([...new Set([...source.matchAll(/invoke\('([a-zA-Z.]+)'/g)].map((m) => m[1]))],
    // MSGR-23.10-DESKTOP: the group pair; MSGR-23.21-DESKTOP: the media three (preview, drop, pick) and stories.postMedia come first, in source order.
    ['stories.mediaPreview', 'stories.dropMedia', 'stories.pickMedia', 'stories.postMedia', 'stories.post', 'stories.customLists', 'stories.customList', 'stories.groupAudiences', 'stories.groupAudience', 'stories.listCandidates', 'stories.listCandidate', 'stories.createList']);
  assert.match(source, /^'use strict';\n/); assert.match(source, /\n\(\(\) => \{\n[\s\S]*\n\}\)\(\);\n$/, 'wrapped: adds no global');
  const ui = await opened('stories-mine', { bridge: false });
  ui.type('Offline'); ui.click(ui.by('story-post')); await ui.idle('no bridge');
  assert.equal(ui.calls.length, 0); assert.equal(ui.by('story-compose').hidden, false);
});

test('MSGR-23.20 AC6: the theme file names the artboard\'s values once, colours and fonts from tokens.css (accent fills the fade), the story hexes as wire values', async () => {
  const css = (await read('src/renderer/story-compose.css')).replace(/\/\*[\s\S]*?\*\//g, ''), tokens = await read('src/renderer/tokens.css');
  for (const pin of [/--sc-panel-width: 390px;/, /--sc-scrim: rgba\(0, 0, 0, 0\.5\);/, /--sc-canvas-height: 440px;/, /--sc-canvas-radius: 24px;/, /--sc-canvas-pad: 28px;/,
    /--sc-text-size: 2rem;/, /--sc-text-leading: 1\.15;/, /--sc-tool: 40px;/, /--sc-tool-radius: 13px;/, /--sc-tool-bg: rgba\(0, 0, 0, 0\.28\);/, /--sc-swatch: 32px;/,
    /--sc-swatch-radius: 12px;/, /--sc-swatch-gap: 12px;/, /--sc-ring: 0 0 0 3px var\(--color-bg\), 0 0 0 5px var\(--color-accent\);/, /--sc-card-radius: 18px;/, /--sc-row: 48px;/,
    /--sc-post-height: 48px;/, /--sc-post-radius: 16px;/, /--sc-close: 44px;/, /--sc-bg-moss: #3E6B14;/, /--sc-bg-ocean: #1F5F8B;/, /--sc-bg-plum: #6B3FA0;/,
    /--sc-bg-clay: #B4532A;/, /--sc-bg-ink: #1C2226;/, /--sc-bg-rose: #A8325E;/, /\.story-canvas\[data-background="ocean"\], \.story-swatch\[data-swatch="ocean"\] \{ background: var\(--sc-bg-ocean\); \}/,
    /\.story-swatch\[aria-checked="true"\] \{ box-shadow: var\(--sc-ring\); \}/, /\.story-post \{[^}]*background: var\(--color-accent-fade\); color: var\(--color-on-accent\);/]) {
    assert.match(css, pin);
  }
  const rules = css.replace(/:root \{[\s\S]*?\n\}/, '');
  assert.doesNotMatch(rules, /#[0-9A-Fa-f]{3,8}\b|rgba?\(|font-family:(?!\s*(var\(|inherit))/, 'outside the named values: only var()s');
  const own = new Set([...css.matchAll(/^\s+(--sc-[a-z0-9-]+):/gm)].map((m) => m[1]));
  for (const [, name] of css.matchAll(/var\((--[a-z0-9-]+)\)/g)) assert.ok(own.has(name) || tokens.includes(`${name}: `), name);
  const html = await read('src/renderer/index.html');
  assert.match(html, /href="\.\/story-compose\.css"/); assert.match(html, /<script src="\.\/stories\.js" defer><\/script><script src="\.\/story-compose\.js" defer><\/script>/);
  assert.doesNotMatch(html, /\sstyle=/i, 'no inline style: the canvas colour is the theme file\'s');
});
