// MSGR-27.6-DESKTOP: the neutral two-tone fade on secondary controls and the press growth on rows and cards, read from the PRODUCTION
// stylesheets (test/fixtures/tokens/css-cascade.mjs, the MSGR-27.16 reader: tokens.css and every component sheet resolved by hand
// through the custom properties in all six System / Light / Dark contexts). No computed-style harness: the measured renderings are
// test/layout/neutral-fade.mjs's (npm run layout), gated by test/workspace-layout.test.mjs. Also the WCAG matrix over the committed
// token values, the inventory sweep of every surface / surface-2 / raised fill, and the verdict functions against synthetic
// measurements that must be refused. Pre-fix red run retained as fixtures/tokens/retained/msgr-27-6-prefix-red.log
// (fixtures/tokens/prefix-red-msgr-27-6.mjs <base>).
import test from 'node:test';
import assert from 'node:assert/strict';
import { contrastRatio } from '../design/tokens/validate.mjs';
import { loadCascade, norm, resolve, topSplit } from './fixtures/tokens/css-cascade.mjs';
import { accentFadeExpected } from './layout/accent-fade.mjs';
import { layoutDigest, reportsDir as reportsBase } from './layout/evidence.mjs';
import { digestDir } from './evidence-dir.mjs';
import { readFile, readdir } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const cascade = await loadCascade(root);
const { sheets, componentRules, contexts, declared, computed, read } = cascade;
const artifact = JSON.parse(await read('design/tokens/msgr-tokens.json'));
const layout = await import('./layout/neutral-fade.mjs').catch(() => null);
const stops = { dark: 'linear-gradient(135deg,#283036 0%,#191F22 100%)', light: 'linear-gradient(135deg,#FBFCF9 0%,#E3E7DF 100%)' };
const fadeOf = (ctx) => norm(`linear-gradient(135deg, ${ctx.mode === 'dark' ? '#283036' : '#FBFCF9'} 0%, ${ctx.mode === 'dark' ? '#191F22' : '#E3E7DF'} 100%)`);
const bgOf = (file, selector, ctx) => computed(file, selector, 'background', ctx);

// Every control, chip, card and bubble that now rests on the fade: [file, selector, the token its label is painted in (null = inherited)].
const converted = [
  ['workspace.css', '.multi-toggle', 'text'], ['workspace.css', '.chip', 'text'], ['workspace.css', '.button-icon', 'text'],
  ['workspace.css', '.pinned', 'text'], ['workspace.css', '.chat-requests', 'text'], ['workspace.css', '.stories-mine', null], ['workspace.css', '.chat-row-add', 'accent'],
  ['workspace.css', '.composer-preview-generate', 'text'], ['workspace.css', '.stories-settings', 'text'], ['username.css', '.username-reset', 'text'],
  ['settings.css', '.settings-choice', 'text'], ['link.css', '.devices-button', 'text'], ['contact-profile.css', '.cp-action', 'accent'],
  ['workspace.css', '.composer-cancel', 'text'], ['workspace.css', '.msg-voice-speed', 'text'], ['workspace.css', '.timer-option', 'text'], ['story-compose.css', '.story-link-add', 'text'],
  ['story-compose.css', '.story-media-choose', 'text']]; // MSGR-23.21-DESKTOP: the Photo / Video pane's Choose button

test('MSGR-27.6 AC1: the Multi button and an unselected folder chip resolve to --neutral-fade in every System / Light / Dark context (MSGR-27.15: the received bubble is the recv fade, test/received-bubble.test.mjs)', () => {
  assert.equal(contexts.length, 6);
  for (const ctx of contexts) {
    for (const [file, selector] of [['workspace.css', '.multi-toggle'], ['workspace.css', '.chip']]) {
      assert.equal(bgOf(file, selector, ctx), fadeOf(ctx), `${ctx.name}: ${selector} is the theme's neutral-1 to neutral-2 fade`);
      assert.equal(fadeOf(ctx), stops[ctx.mode]);
    }
    assert.match(ctx.vars['--color-neutral-fade'], /var\(--color-neutral-1\).*var\(--color-neutral-2\)/, 'the token is built from the two stops, resolved per context');
  }
  // The existing 1px outline of Multi and the chip is kept, and the selected chip keeps the accent fade (rows and it rest unchanged).
  for (const selector of ['.multi-toggle', '.chip']) assert.match(declared('workspace.css', selector, 'border').value, /var\(--ws-line\) solid var\(--color-line\)/);
  assert.match(declared('workspace.css', '.chip[aria-pressed="true"]', 'background').value, /^var\(--color-accent-fade\)$/);
  assert.match(declared('workspace.css', '.chip[aria-selected="true"]', 'background').value, /^var\(--color-accent-fade\)$/);
  // An emoji-only bubble stays bubble-less (MSGR-14.28), and the sent bubble stays the accent fade.
  assert.match(declared('workspace.css', '.msg[data-emoji-only] .msg-bubble', 'background').value, /^none$/);
  assert.match(declared('workspace.css', '.msg-own', 'background').value, /var\(--color-accent-fade\)/);
});

test('MSGR-27.6 AC1: the fade is a generated, sourced token of both modes: the artifact names it, tokens.css renders it in every theme block', () => {
  assert.deepEqual(artifact.gradient['neutral-fade'].stops, [{ ref: '{color.neutral-1}', at: '0%' }, { ref: '{color.neutral-2}', at: '100%' }]);
  assert.equal(artifact.gradient['neutral-fade'].angle, 135);
  assert.equal(artifact.gradient['neutral-fade'].source.export, 'DesignSystemMonochrome');
  assert.equal((cascade.tokensCss.match(/^\s*--color-neutral-fade: linear-gradient\(135deg, var\(--color-neutral-1\) 0%, var\(--color-neutral-2\) 100%\);/gm) ?? []).length, 3, 'dark root, OS-light block, explicit light');
  for (const mode of ['dark', 'light']) assert.match(cascade.tokensCss, new RegExp(`--${mode}-color-neutral-fade: linear-gradient\\(135deg, var\\(--${mode}-color-neutral-1\\) 0%, var\\(--${mode}-color-neutral-2\\) 100%\\);`));
  for (const [mode, one, two] of [['dark', '#283036', '#191F22'], ['light', '#FBFCF9', '#E3E7DF']]) {
    assert.equal(artifact.color['neutral-1'][mode], one); assert.equal(artifact.color['neutral-2'][mode], two);
  }
});

test('MSGR-27.6 AC2: primary and muted text meet 4.5:1 against both stops of the fade in both themes (8 pairs), and the inks actually painted on it are those tokens', () => {
  assert.deepEqual(artifact.gradient['neutral-fade'].stops.map((s) => s.ref), ['{color.neutral-1}', '{color.neutral-2}'], 'the matrix pins the real fade');
  let pairs = 0;
  for (const mode of ['dark', 'light']) for (const fg of ['text', 'muted']) for (const stop of ['neutral-1', 'neutral-2']) {
    const ratio = contrastRatio(artifact.color[fg][mode], artifact.color[stop][mode]);
    assert.ok(ratio >= 4.5, `${mode}: ${fg} on ${stop} is ${ratio}`); pairs++;
  }
  assert.equal(pairs, 8);
  // Each control's own label colour, resolved per context, against both stops of that context (accent is the extra, non-AC row).
  const hexOf = (ctx, name) => ctx.vars[`--color-${name}`];
  for (const ctx of contexts) for (const [file, selector, token] of converted) {
    if (!token) continue;
    assert.equal(computed(file, selector, 'color', ctx), norm(hexOf(ctx, token)), `${ctx.name}: ${selector} label colour`);
    for (const stop of ['neutral-1', 'neutral-2']) assert.ok(contrastRatio(hexOf(ctx, token), hexOf(ctx, stop)) >= 4.5, `${ctx.name}: ${selector} ${token} on ${stop}`);
  }
  // Inherited / meta inks: the received bubble (now the recv fade, MSGR-27.15) declares no colour of its own and its meta is recv-muted;
  // the plain meta and My story card's sub line are muted. The author line and mention inks are checked below on the recv stops.
  assert.equal(declared('workspace.css', '.msg-bubble', 'color'), null);
  assert.match(declared('workspace.css', '.msg-bubble .msg-meta', 'color').value, /var\(--color-recv-muted\)/);
  assert.match(declared('workspace.css', '.msg-meta', 'color').value, /var\(--color-muted\)/);
  assert.match(declared('workspace.css', '.stories-mine-sub', 'color').value, /var\(--color-muted\)/);
  // MSGR-11.256-DESKTOP nit 3: the author line (ink-blue) and the mention (accent) sit on the RECEIVED bubble, so they are judged on
  // its recv-1 / recv-2 stops (read from the bubble's declared fade, never the neutral ones, which no bubble rests on since MSGR-27.15).
  assert.deepEqual(authorInkFindings(cascade), []);
});

/** The author-line and mention inks on the stops of the surface they sit on, as a list of failures (empty = green). */
function authorInkFindings(c) {
  const bubble = c.declared('workspace.css', '.msg-bubble', 'background')?.value ?? '';
  const fadeName = /^var\(--color-([\w-]+)\)$/.exec(bubble)?.[1];
  const stopNames = (artifact.gradient[fadeName]?.stops ?? []).map((s) => /^\{color\.([\w-]+)\}$/.exec(s.ref)?.[1]);
  if (stopNames.length !== 2 || stopNames.some((n) => !n)) return [`the received bubble background ${bubble} names no two-stop fade`];
  const out = [], hexOf = (ctx, name) => norm(resolve(`var(--color-${name})`, ctx.vars));
  for (const ctx of c.contexts) for (const [selector, token] of [['.msg-author', 'ink-blue'], ['.mention', 'accent']]) {
    const ink = c.computed('workspace.css', selector, 'color', ctx);
    if (ink !== hexOf(ctx, token)) out.push(`${ctx.name}: ${selector} color ${ink}, not --color-${token}`);
    for (const stop of stopNames) {
      const ratio = ink ? contrastRatio(ink, hexOf(ctx, stop)) : 0;
      if (ratio < 4.5) out.push(`${ctx.name}: ${selector} on ${stop} is ${ratio}`);
    }
  }
  return out;
}
test('MSGR-11.256 N3: the author line and mention inks meet 4.5:1 on the received bubble\'s recv stops, and a muted author line is refused', async () => {
  assert.deepEqual(authorInkFindings(cascade), []);
  assert.equal(contexts.length, 6);
  // Broken candidate (the red proof: production already complies): the author line on --color-muted is below 4.5:1 on dark recv-1.
  const css = sheets['workspace.css'], muted = css.replace(/(\.msg-author \{[^}]*?color: )var\(--color-ink-blue\)/, '$1var(--color-muted)');
  assert.notEqual(muted, css, 'the mutation applied');
  assert.ok(authorInkFindings(await loadCascade(root, { 'workspace.css': muted })).length > 0, 'a muted author line is refused');
});

// The inventory sweep (task 2): every plain rule filling a surface / surface-2 / raised background is either converted to the fade
// (so it no longer appears) or named here with the reason it keeps its fill.
const patterns = [
  [/:disabled$|\[aria-disabled="true"\]$/, 'a disabled control stays flat (AC4): --raised, never the fade'],
  [/(:hover|:focus)$|\[aria-(selected|current|pressed)="true"\]|\[data-open-slot\]/, 'a state fill of a row or ghost action (selected / current / pressed / hover), not a resting control'],
];
const exceptions = {
  'groups.css .group-field': 'text input', 'onboarding.css .onboarding-field': 'text input', 'profile-edit.css .profile-edit-input': 'text input',
  'story-compose.css .story-link-input': 'text input', 'username.css .username-field': 'text input', 'workspace.css .composer-field': 'text input',
  'workspace.css .list-search': 'search field (an input row, not a button)', 'workspace.css .chat-search': 'in-chat search field row',
  'link.css .unlink-dialog': 'confirm panel', 'link.css .idle-footer': 'footer panel', 'link.css .idle-banner': 'banner panel',
  'onboarding.css .onboarding-card': 'onboarding card, not clickable', 'settings.css .settings-card': 'settings section card, not clickable',
  'settings.css .settings-licenses': 'licenses panel', 'story-compose.css .story-send-to': 'Send to card container (its rows are radios)',
  'story-media.css .story-media-dialog': 'dialog panel', 'toasts.css .toast': 'in-window toast card (DesktopInAppNotification artboard fill)',
  'toasts.css .toast-avatar': 'avatar tile', 'workspace.css .folder-menu': 'menu panel (its items are rows)', 'workspace.css .picker': 'picker panel',
  'workspace.css .avatar': 'avatar tile', 'workspace.css .msg-quote': 'quote block inside a bubble', 'workspace.css .composer-quote': 'reply bar panel',
  'workspace.css .composer-preview': 'link-preview bar panel', 'workspace.css .msg-preview': 'stored link-preview card inside a bubble',
  'workspace.css .viewer-canvas': 'image viewer canvas', 'workspace.css .column-slot': 'column header slot', 'workspace.css .details-rows': 'details card (its rows keep their fill)',
  'workspace.css .folder-confirm-panel': 'confirm panel', 'workspace.css .folder-undo': 'Undo toast card', 'workspace.css .msg-reaction': 'reaction count tag (a span, not a control)',
  'workspace.css .privacy-card': 'settings card container', 'workspace.css :where(.story-initials)': 'avatar tile',
  'workspace.css .msg-thumb': 'image placeholder behind a thumbnail',
  'groups.css .group-add-panel': 'Add members dialog panel', 'groups.css .group-add-tile': 'avatar tile', 'groups.css .group-add-chip-tile': 'avatar tile',
  'groups.css .group-add-selected': 'Add members Selected pane container (its chips are not controls; their Remove buttons are ghost)',
  'screenshot-lock.css .screenshot-lock-card': 'MSGR-33.11-DESKTOP locked-chat card panel, not clickable', 'screenshot-lock.css .screenshot-banner': 'MSGR-33.11-DESKTOP peer lock banner panel, not clickable',
  'screenshot-lock.css .screenshot-open-note': 'MSGR-16.3-DESKTOP locked preview column note panel (the lock card\'s surface), not clickable',
  'story-viewer.css .dsv-menu': 'MSGR-23.13-DESKTOP More options menu panel (its items are rows)', 'story-viewer.css :where(.dsv-avatar)': 'avatar tile',
  'story-viewer.css .dsv-flank': 'MSGR-23.13-DESKTOP Previous / Next story: the DesktopStories artboard\'s surface fill, kept (named gap)',
  'story-viewer.css .dsv-close': 'MSGR-23.13-DESKTOP Close: the DesktopStories artboard\'s surface fill, kept (named gap)',
  'contact-profile.css .cp-block':'destructive label (--color-warn): its 4.5:1 on the fade is not part of the ticket, left flat (named gap)',
  'contact-profile.css .cp-sheet': 'MSGR-18.6-DESKTOP nickname sheet panel, not clickable (its buttons are the controls)',
  'story-compose.css .story-tabs': 'MSGR-23.21-DESKTOP the Text / Photo / Video segmented control\'s container (StoryCompose.dc.html\'s surface fill; its tabs are the controls, the selected one on --raised)',
  'story-compose.css .story-compose:not([data-mode="text"]) .story-canvas': 'MSGR-23.21-DESKTOP the Photo / Video canvas panel (a surface behind the Choose pane, not clickable; no artboard: named gap)',
  'call.css .call-panel': 'call card panel (MSGR-15.9-DESKTOP; the in-window toast card\'s fill)', 'call.css .call-avatar': 'avatar tile',
  // MSGR-15.10-DESKTOP: video. The area, the peer's tile and the self view are picture tiles (Call.dc.html's participant tiles), the media host page's
  // backdrop is the same tile colour, and the card's camera list is a menu surface like the card itself: none is a control.
  'call.css .call-video-area': 'video area tile (MSGR-15.10-DESKTOP; Call.dc.html participant tile)', 'call.css .call-cameras': 'the call card\'s camera list surface (MSGR-15.10-DESKTOP)',
  'call.css .call-media-host': 'the private media host page backdrop (MSGR-15.10-DESKTOP)', 'call.css .call-remote': 'the peer\'s video tile (MSGR-15.10-DESKTOP)',
  'call.css .call-self': 'the self view tile (MSGR-15.10-DESKTOP)',
  // MSGR-15.11-DESKTOP: the return banner (Desktop.dc.html:65-68's surface fill, not a control: its Return to call button is the accent control) and the call
  // window's own panels (iPadCall.dc.html's participant tile, the control bar's container and the camera list's menu surface; none is clickable).
  'call.css .call-panel[data-mode="banner"]': 'the return banner panel (Desktop.dc.html:65 surface fill; its button is the accent control)',
  'call-window.css .cw-tile': 'the peer tile (iPadCall.dc.html:51), not clickable', 'call-window.css .cw-video-area': 'video area tile (MSGR-15.10-DESKTOP; reported rectangle)',
  'call-window.css .cw-bar': 'the control bar container (iPadCall.dc.html:60; its buttons are the controls)', 'call-window.css .cw-cameras': 'the camera list menu surface',
};
const isNamed = (key) => Object.hasOwn(exceptions, key) || patterns.some(([re]) => re.test(key));
test('MSGR-27.6 task 2: every remaining surface / surface-2 / raised fill is a named exception, and every converted control rests on the fade', () => {
  const flat = new Set(['var(--color-surface)', 'var(--color-surface-2)', 'var(--color-raised)']);
  const found = new Set();
  for (const r of componentRules) {
    if (r.context.media || r.context.keyframes) continue;
    if (!r.decls.some((d) => /^background(-color)?$/.test(d.prop) && flat.has(norm(d.value)))) continue;
    for (const selector of r.selectors) found.add(`${r.file} ${selector}`);
  }
  const unnamed = [...found].filter((k) => !isNamed(k));
  assert.deepEqual(unnamed, [], 'a flat fill that is neither converted nor a named exception');
  assert.deepEqual(Object.keys(exceptions).filter((k) => !found.has(k)), [], 'a named exception that no longer fills flat');
  for (const [file, selector] of converted) {
    const hit = declared(file, selector, 'background');
    assert.ok(hit && /var\(--color-neutral-fade\)/.test(hit.value), `${file} ${selector} rests on --color-neutral-fade`);
    assert.ok(!found.has(`${file} ${selector}`), `${file} ${selector} keeps no flat fill`);
  }
});

// The row / card hosts and the no-fill subset, read from press.css's source (the one shared definition, nested rules).
const pressCss = sheets['press.css'];
const hostSource = /:where\(([\s\S]*?)\) \{\n  position: relative; isolation: isolate;/.exec(pressCss)?.[1] ?? '';
const hostList = topSplit(hostSource, ',');
const ghostSource = /&:where\(([\s\S]*?)\)::after \{ background: var\(--color-raised\); \}/.exec(pressCss)?.[1] ?? '';
const ghostList = topSplit(ghostSource, ',');
const rowHosts = ['.chat-row', '.settings-nav-item', '.story-row', '.picker-option', '.group-person', 'button.details-row', '.folder-menu-item', '.stories-mine'];
const rowGhosts = ['.chat-row:not([aria-selected="true"])', '.settings-nav-item:not([aria-current="true"])', '.story-row:not([aria-current="true"])',
  '.picker-option:not([aria-selected="true"])', '.group-person:not([aria-checked="true"])', 'button.details-row', '.folder-menu-item'];

test('MSGR-27.6 AC3 / task 3: every clickable row and card is a host of the ONE press definition, and an unselected row without a fill shows --raised', () => {
  for (const host of rowHosts) assert.ok(hostList.includes(host), `${host} is a press host`);
  for (const g of rowGhosts) assert.ok(ghostList.includes(g), `${g} shows --raised while held`);
  for (const g of ['.chip', '.multi-toggle', '.devices-button', '.stories-settings', '.composer-preview-generate']) assert.ok(!ghostList.some((x) => x.startsWith(g)), `${g} rests on the fade, so its layer inherits it`);
  // The pinned-message bar: its button is the held surface and stays a no-fill (--raised) one.
  assert.ok(hostList.includes('.pinned-open') && ghostList.includes('.pinned-open'));
  assert.equal((pressCss.match(/:where\(\.button-accent/g) ?? []).length, 1, 'still exactly one host list');
  for (const [file, css] of Object.entries(sheets)) if (file !== 'press.css') assert.doesNotMatch(css, /:active\b|data-pressed/, `${file} defines no press of its own`);
  assert.doesNotMatch(pressCss, /Rows and cards are a later ticket/);
  assert.match(pressCss, /@media \(prefers-reduced-motion: reduce\) \{\s*&::after \{ transition: none; \}/);
});

test('MSGR-27.6 task 3 / 4: the rows keep their rest fills, and each is a <button>, so press.js (closest(\'button\')) holds it for Space and Enter', async () => {
  for (const ctx of contexts) {
    assert.equal(computed('workspace.css', '.chat-row', 'background', ctx), 'transparent');
    assert.equal(computed('workspace.css', '.chat-row[aria-selected="true"]', 'background', ctx), norm(ctx.vars['--color-surface']));
    assert.equal(computed('settings.css', '.settings-nav-item', 'background', ctx), 'transparent');
    assert.equal(computed('settings.css', '.settings-nav-item:hover', 'background', ctx), norm(ctx.vars['--color-surface-2']));
    assert.equal(computed('settings.css', '.settings-nav-item[aria-current="true"]', 'background', ctx), norm(ctx.vars['--color-surface']));
    assert.equal(computed('workspace.css', '.story-row', 'background', ctx), 'transparent');
    assert.equal(computed('workspace.css', '.picker-option', 'background', ctx), 'transparent');
    assert.equal(computed('workspace.css', '.folder-menu-item', 'background', ctx), 'transparent');
  }
  const html = await read('src/renderer/index.html');
  assert.equal((html.match(/<button class="settings-nav-item"/g) ?? []).length, 11);
  assert.equal((html.match(/class="settings-nav-item"/g) ?? []).length, 11, 'every navigation row is a button');
  for (const [file, pattern] of [['chats.js', /el\('button', 'chat-row'\)/], ['chats.js', /el\('button', 'picker-option'\)/], ['stories.js', /el\('button', 'story-row'\)/],
    ['groups.js', /row\.type = 'button'; row\.className = 'group-person'/], ['folders.js', /el\('button', 'folder-menu-item'/], ['timer.js', /createElement\('button'\); b\.type = 'button'; b\.className = 'folder-menu-item'/]])
    assert.match(await read(`src/renderer/${file}`), pattern, `${file}: ${pattern}`);
  assert.match(await read('src/renderer/press.js'), /node\.closest\('button'\)/);
  // The pinned bar's clickable part is its button, and no row sits in a net-zero clip it cannot grow into.
  assert.match(html, /<div id="conversation-pinned" class="pinned"[^>]*><button id="conversation-pinned-open" class="pinned-open"/);
  // The full-bleed scroll lists keep 1px of room (equal padding and negative margin: net zero), so the held layer is not clipped.
  assert.match(sheets['settings.css'], /\.settings-nav \{[^}]*padding: var\(--space-5\) var\(--space-3\) var\(--space-5\) 1px; margin-left: -1px;/);
  assert.match(sheets['workspace.css'], /\.picker-list \{[^}]*padding: 1px; margin: -1px;/);
  assert.match(sheets['groups.css'], /\.group-people \{[^}]*padding: 1px; margin: -1px;/);
  assert.match(sheets['settings.css'], /\.settings-nav \{ position: static;[^}]*margin: 0 0 var\(--space-4\);/, 'the stacked (< 940 px) column resets the inset');
});

// A disabled neutral-fade control stays flat: its :disabled rule resolves to a non-gradient fill in all six contexts. A destructive
// confirm (.devices-button.unlink-confirm) is not a neutral-fade control: it keeps link.css's warn fade, so the rule excludes it.
// The speed <select> is never `disabled` (voice.js sets only aria-disabled, so it keeps keyboard focus): its state is the attribute.
const disabledSelector = (host) => (host === '.devices-button' ? '.devices-button:not(.unlink-confirm):disabled'
  : host === '.msg-voice-speed' ? '.msg-voice-speed[aria-disabled="true"]' : `${host}:disabled`);
const hosts = ['.multi-toggle', '.chip', '.composer-preview-generate', '.stories-settings', '.devices-button', '.username-reset', '.settings-choice',
  '.cp-action', '.chat-requests', '.chat-row-add', '.stories-mine', '.composer-cancel', '.msg-voice-speed', '.timer-option', '.story-link-add', '.button-icon'];
function disabledFills(c) {
  return hosts.map((host) => {
    const hit = c.componentRules.filter((r) => r.file === 'workspace.css' && !r.context.media && r.selectors.some((s) => (host === '.button-icon' ? s.startsWith('.button-icon:not(') && s.endsWith(':disabled') : s === disabledSelector(host))))
      .flatMap((r) => r.decls.filter((d) => d.prop === 'background')).at(-1);
    return [host, hit ? norm(hit.value) : null];
  });
}
test('MSGR-27.6 AC4: a disabled neutral-fade control resolves to the flat --raised fill, never the fade, in every context; the ghost icon buttons keep background: none', async () => {
  for (const [host, fill] of disabledFills(cascade)) assert.equal(fill, 'var(--color-raised)', disabledSelector(host));
  // The state the speed control actually reaches is the one the flat rule names (voice.js never sets `disabled` on it).
  assert.match(await read('src/renderer/voice.js'), /c\.speed\.setAttribute\('aria-disabled', fixed\)/);
  assert.doesNotMatch(await read('src/renderer/voice.js'), /speed\.disabled\s*=/);
  for (const ctx of contexts) assert.doesNotMatch(norm(ctx.vars['--color-raised']), /gradient/);
  const rule = componentRules.find((r) => r.file === 'workspace.css' && r.selectors.some((s) => s.startsWith('.button-icon:not(')));
  const notList = rule?.selectors.find((s) => s.startsWith('.button-icon:not('));
  assert.ok(notList && ['.chat-search *', '.composer-quote-cancel', '.composer-preview-remove', '.cp-back'].every((s) => notList.includes(s)), 'the ghost variants are excluded');
  assert.match(declared('workspace.css', '.button-accent:disabled', 'background').value, /var\(--color-raised\)/);
  // press.css still never presses a disabled control (the layer needs :not(:disabled, [aria-disabled="true"]), MSGR-11.237), and press.js skips it.
  assert.match(pressCss, /&:is\(:active, \[data-pressed="true"\]\):not\(:disabled, \[aria-disabled="true"\]\)::after/);
});
test('MSGR-27.6 AC4: a disabled destructive confirm (.unlink-confirm: Unlink, Leave, Disband, Delete, Report, Block, Discard) keeps its warn fade under on-warn text', () => {
  // No component rule that can reach a disabled .devices-button.unlink-confirm sets its background, so link.css's .unlink-confirm wins.
  const reaches = (s) => /:disabled\b/.test(s) && /\.(devices-button|unlink-confirm)\b/.test(s) && !s.includes(':not(.unlink-confirm)');
  const overriding = componentRules.filter((r) => !r.context.media && r.selectors.some(reaches) && r.decls.some((d) => /^background/.test(d.prop)));
  assert.deepEqual(overriding.map((r) => [r.file, r.line, r.selectors.filter(reaches)]), [], 'no :disabled fill reaches .unlink-confirm');
  for (const ctx of contexts) {
    assert.equal(computed('link.css', '.unlink-confirm', 'background', ctx), norm(resolve('var(--color-warn-fade)', ctx.vars)), `${ctx.name}: warn fade`);
    assert.equal(computed('link.css', '.unlink-confirm', 'color', ctx), norm(resolve('var(--color-on-warn)', ctx.vars)), `${ctx.name}: on-warn text`);
  }
});
test('MSGR-27.6 AC4 broken candidate: with the :disabled rule removed a neutral-fade control would keep the fade, and the guard sees it', async () => {
  const mutated = sheets['workspace.css'].replace(/\.multi-toggle:disabled, [\s\S]*?background: var\(--color-raised\); \}\n/, '');
  assert.notEqual(mutated, sheets['workspace.css'], 'the mutation applied');
  const broken = await loadCascade(root, { 'workspace.css': mutated });
  assert.ok(disabledFills(broken).some(([, fill]) => fill !== 'var(--color-raised)'), 'the guard goes red on the broken candidate');
});

// ---- The measured verdicts (test/layout/neutral-fade.mjs), against synthetic measurements, must refuse a missing layer, a moved box. ----
const raised = { dark: 'rgb(31, 38, 42)', light: 'rgb(233, 236, 230)' };
const spring = 'cubic-bezier(0.2, 0.9, 0.3, 1.25)';
const layer = (o) => ({ content: '""', opacity: '0', inset: [0, 0, 0, 0], radii: [8, 8, 8, 8], image: 'none', color: 'rgba(0, 0, 0, 0)', duration: '0.2s, 0.2s, 0.12s', timing: `${spring}, ${spring}, ease`, ...o });
const measure = (theme, o = {}) => ({ rect: [0, 100, 300, 50], parent: [0, 0, 320, 600], siblings: [[0, 40, 300, 50], [0, 160, 300, 50]], padding: '0px', outline: 'none', border: [0, 0, 0, 0],
  radii: [8, 8, 8, 8], image: 'none', color: 'rgba(0, 0, 0, 0)', ink: 'rgb(238, 241, 236)', borderColor: 'rgb(1, 1, 1)', shadow: 'none', active: false, dataPressed: null, running: 0,
  layer: layer({ color: raised[theme] }), ...o });
const heldCase = (theme, input = 'space') => ({ name: 'chat-row', input, fill: 'raised', attempt: 1, state: { before: 'false|null', after: 'false|null' }, before: measure(theme),
  during: measure(theme, { dataPressed: 'true', layer: layer({ opacity: '1', inset: [-1, -1, -1, -1], radii: [9, 9, 9, 9], color: raised[theme] }) }), after: measure(theme) });
const skip = layout ? test : (name, fn) => test(name, () => assert.fail('test/layout/neutral-fade.mjs is missing'));
skip('MSGR-27.6 AC3: the row-press verdict accepts a grown --raised layer and refuses a missing layer, a moved neighbour and a selected row', () => {
  for (const theme of ['dark', 'light']) {
    assert.equal(layout.rowPressCaseVerdict(theme, heldCase(theme)), true);
    const g = heldCase(theme);
    assert.equal(layout.rowPressCaseVerdict(theme, { ...g, during: { ...g.during, layer: layer({ color: raised[theme] }) } }), false, 'no layer drawn (opacity 0, no growth)');
    assert.equal(layout.rowPressCaseVerdict(theme, { ...g, during: { ...g.during, layer: { ...g.during.layer, inset: [0, 0, 0, 0] } } }), false, 'no growth');
    assert.equal(layout.rowPressCaseVerdict(theme, { ...g, during: { ...g.during, siblings: [[0, 40, 300, 50], [0, 161, 300, 50]] } }), false, 'the row below moved');
    assert.equal(layout.rowPressCaseVerdict(theme, { ...g, during: { ...g.during, rect: [0, 100, 300, 52] } }), false, 'the pressed row changed size');
    assert.equal(layout.rowPressCaseVerdict(theme, { ...g, state: { before: 'true|null', after: 'true|null' } }), false, 'the selected row is not a no-fill row');
    assert.equal(layout.rowPressCaseVerdict(theme, { ...g, before: measure(theme, { siblings: [[0, 160, 300, 50]] }) }), false, 'a chat row needs rows both sides');
  }
});
skip('MSGR-27.6 AC1: the rest verdict accepts the two stops and refuses a flat bubble, a missing token and a moved theme', () => {
  const good = (theme) => ({ theme, probe: layout.neutralFadeExpected[theme],
    rows: layout.neutralFadeTargets.map((t) => ({ name: t.name, image: layout.neutralFadeExpected[theme], color: 'rgba(0, 0, 0, 0)', border: t.border, ink: '', running: 0 })),
    system: ['dark', 'light'].map((os) => ({ os, probe: layout.neutralFadeExpected[os], images: layout.neutralFadeTargets.map(() => layout.neutralFadeExpected[os]) })) });
  for (const theme of ['dark', 'light']) {
    const m = { ...good(theme), selectedChip: accentFadeExpected[theme].image };
    assert.equal(layout.neutralFadeVerdict(theme, m), true);
    assert.equal(layout.neutralFadeVerdict(theme, { ...m, rows: m.rows.map((r) => (r.name === 'multi' ? { ...r, image: 'none' } : r)) }), false, 'a flat Multi button');
    assert.equal(layout.neutralFadeVerdict(theme, { ...m, rows: m.rows.slice(0, 2) }), false, 'a control is missing');
    assert.equal(layout.neutralFadeVerdict(theme, { ...m, system: m.system.map((s) => ({ ...s, images: s.images.map(() => layout.neutralFadeExpected.dark) })) }), false, 'System ignores the OS scheme');
    assert.equal(layout.neutralFadeVerdict(theme, { ...m, selectedChip: layout.neutralFadeExpected[theme] }), false, 'the selected chip lost the accent fade');
  }
  assert.equal(layout.neutralFadeExpected.dark, 'linear-gradient(135deg, rgb(40, 48, 54) 0%, rgb(25, 31, 34) 100%)');
});
skip('MSGR-27.6 AC4: the disabled verdict accepts a flat, inert button and refuses a faded or pressed one', () => {
  for (const theme of ['dark', 'light']) {
    const flat = (o = {}) => measure(theme, { disabled: true, focused: false, color: raised[theme], ...o });
    const c = { name: 'multi', input: 'space', signal: true, before: flat(), during: flat() };
    assert.equal(layout.disabledCaseVerdict(theme, c), true);
    assert.equal(layout.disabledCaseVerdict(theme, { ...c, before: flat({ image: layout.neutralFadeExpected[theme] }) }), false, 'a disabled fade');
    assert.equal(layout.disabledCaseVerdict(theme, { ...c, during: flat({ layer: layer({ opacity: '1' }) }) }), false, 'a layer drawn');
    assert.equal(layout.disabledCaseVerdict(theme, { ...c, during: flat({ dataPressed: 'true' }) }), false, 'held');
    assert.equal(layout.disabledCaseVerdict(theme, { ...c, signal: false }), false, 'the input never arrived');
    assert.equal(layout.disabledCaseVerdict(theme, { ...c, input: 'mouse', pixels: [{ band: 12, beyond: 0 }, { band: 0, beyond: 0 }, { band: 0, beyond: 0 }, { band: 0, beyond: 0 }] }), false, 'a band painted');
  }
});
skip('MSGR-11.237 N1: the aria-disabled verdict accepts an inert, focused aria-disabled="true" button and refuses a layer, a held state, a band, a silent input and a non-aria case', () => {
  for (const theme of ['dark', 'light']) {
    // Unlike a disabled button it keeps focus (the ring is in both readings), so `focused` is not part of the verdict.
    const inert = (o = {}) => measure(theme, { disabled: false, ariaDisabled: 'true', focused: true, outline: 'auto 1px rgb(1, 2, 3)', image: layout.neutralFadeExpected[theme], ...o });
    const c = { name: 'multi', input: 'space', signal: true, before: inert(), during: inert() };
    assert.equal(layout.ariaDisabledCaseVerdict(theme, c), true);
    assert.equal(layout.ariaDisabledCaseVerdict(theme, { ...c, input: 'mouse', pixels: [0, 1, 2, 3].map(() => ({ band: 0, beyond: 0 })) }), true);
    const ring = { outline: 'auto 1px rgb(9, 9, 9)' };
    assert.equal(layout.ariaDisabledCaseVerdict(theme, { ...c, during: inert(ring) }), true, 'a key press switches on the UA focus ring: not a press effect');
    assert.equal(layout.ariaDisabledCaseVerdict(theme, { ...c, input: 'mouse', pixels: [0, 1, 2, 3].map(() => ({ band: 0, beyond: 0 })), during: inert(ring) }), false, 'a mouse press changes no outline');
    assert.equal(layout.ariaDisabledCaseVerdict(theme, { ...c, during: inert({ layer: layer({ opacity: '1' }) }) }), false, 'a layer drawn');
    assert.equal(layout.ariaDisabledCaseVerdict(theme, { ...c, during: inert({ dataPressed: 'true' }) }), false, 'held');
    assert.equal(layout.ariaDisabledCaseVerdict(theme, { ...c, during: inert({ rect: [0, 100, 300, 52] }) }), false, 'a box moved');
    assert.equal(layout.ariaDisabledCaseVerdict(theme, { ...c, input: 'mouse', pixels: [{ band: 12, beyond: 0 }, { band: 0, beyond: 0 }, { band: 0, beyond: 0 }, { band: 0, beyond: 0 }] }), false, 'a band painted');
    assert.equal(layout.ariaDisabledCaseVerdict(theme, { ...c, signal: false }), false, 'the input never arrived');
    assert.equal(layout.ariaDisabledCaseVerdict(theme, { ...c, before: inert({ ariaDisabled: null }) }), false, 'not aria-disabled at all');
    assert.equal(layout.ariaDisabledCaseVerdict(theme, { ...c, before: inert({ disabled: true }) }), false, 'a `disabled` button is the other case');
  }
});
skip('MSGR-11.237 N1 measured: the current layout digest\'s retained report carries a passing aria-disabled press check, re-derived here for both themes', async () => {
  const dir = digestDir(reportsBase, await layoutDigest());
  const names = (await readdir(dir).catch(() => [])).filter((n) => n.endsWith('.json')).sort();
  assert.ok(names.length > 0, 'no retained layout report for the current layout sources: run `node scripts/source-evidence.mjs`');
  for (const name of names) {
    const report = JSON.parse(await readFile(new URL(name, dir), 'utf8'));
    assert.equal(report.checks.find((c) => c.name === layout.ariaDisabledPressCheck)?.pass, true, `${name}: the aria-disabled press check ran and passed`);
    for (const theme of ['dark', 'light']) assert.equal(layout.ariaDisabledVerdict(theme, report.measurements.ariaDisabledPress?.[theme]), true, `${name} ${theme}`);
  }
});

// ---- MSGR-11.256-DESKTOP nit 1: the received bubble's rest, System mode included, is measured again (recvBubbleCheck). ----
const rgbOf = (hex) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
skip('MSGR-11.256 N1: the expected recv literals are the artifact\'s recv-1 / recv-2 / recv-muted / muted, converted to rgb()', () => {
  for (const mode of ['dark', 'light']) {
    const c = (name) => rgbOf(artifact.color[name][mode]);
    assert.equal(layout.recvFadeExpected[mode], `linear-gradient(135deg, ${c('recv-1')} 0%, ${c('recv-2')} 100%)`, `${mode}: recv fade`);
    assert.equal(layout.recvMutedExpected[mode], c('recv-muted'), `${mode}: recv-muted`);
    assert.equal(layout.mutedExpected[mode], c('muted'), `${mode}: muted`);
  }
  assert.equal(layout.recvBubbleTarget.selector, '#transcript .msg:not(.msg-own) .msg-bubble');
  assert.ok(!layout.neutralFadeTargets.some((t) => t.name === layout.recvBubbleTarget.name), 'the neutral matrix keeps the bubble out (MSGR-27.15)');
});
skip('MSGR-11.256 N1: the received-bubble verdict accepts a good measurement and refuses the 27.15-era bubble, a System that ignores the OS, a missing entry, a muted voice ink, a border that does not follow, a changed control and a running animation', () => {
  const good = (theme) => ({ theme, probe: layout.recvFadeExpected[theme], bubble: { image: layout.recvFadeExpected[theme], border: '0px', running: 0 },
    voice: { ink: layout.recvMutedExpected[theme], border: layout.recvMutedExpected[theme] }, ownVoice: { ink: layout.mutedExpected[theme], border: layout.mutedExpected[theme] },
    system: ['dark', 'light'].map((os) => ({ os, probe: layout.recvFadeExpected[os], image: layout.recvFadeExpected[os], voiceInk: layout.recvMutedExpected[os] })) });
  for (const theme of ['dark', 'light']) {
    const m = good(theme), other = theme === 'dark' ? 'light' : 'dark';
    assert.equal(layout.recvBubbleVerdict(theme, m), true);
    assert.equal(layout.recvBubbleVerdict(theme, { ...m, bubble: { ...m.bubble, image: layout.neutralFadeExpected[theme] } }), false, 'the bubble on the neutral fade');
    assert.equal(layout.recvBubbleVerdict(theme, { ...m, bubble: { ...m.bubble, image: layout.recvFadeExpected[other] } }), false, 'the other theme\'s fade');
    assert.equal(layout.recvBubbleVerdict(theme, { ...m, system: m.system.map((s) => ({ ...s, image: layout.recvFadeExpected.dark })) }), false, 'System ignores the OS scheme');
    assert.equal(layout.recvBubbleVerdict(theme, { ...m, system: m.system.map((s) => ({ ...s, voiceInk: layout.mutedExpected[s.os] })) }), false, 'System voice ink on --color-muted');
    assert.equal(layout.recvBubbleVerdict(theme, { ...m, system: m.system.slice(0, 1) }), false, 'a System entry is missing');
    assert.equal(layout.recvBubbleVerdict(theme, { ...m, system: undefined }), false, 'no System entries');
    assert.equal(layout.recvBubbleVerdict(theme, { ...m, voice: { ...m.voice, ink: layout.mutedExpected[theme] } }), false, 'the voice ink on --color-muted (nit 2 regression)');
    assert.equal(layout.recvBubbleVerdict(theme, { ...m, voice: { ...m.voice, border: layout.mutedExpected[theme] } }), false, 'the border does not follow the ink');
    assert.equal(layout.recvBubbleVerdict(theme, { ...m, ownVoice: { ...m.ownVoice, ink: layout.recvMutedExpected[theme] } }), false, 'the sent-bubble control changed');
    assert.equal(layout.recvBubbleVerdict(theme, { ...m, bubble: { ...m.bubble, running: 1 } }), false, 'an animation is still running');
    assert.equal(layout.recvBubbleVerdict(theme, { ...m, bubble: { ...m.bubble, border: '1px' } }), false, 'a bubble border');
    assert.equal(layout.recvBubbleVerdict(theme, { ...m, theme: other }), false, 'the wrong theme');
    assert.equal(layout.recvBubbleVerdict(theme, undefined), false, 'nothing measured');
  }
});
skip('MSGR-11.256 N1 measured: the current layout digest\'s retained report carries a passing received-bubble check, re-derived here for both themes', async () => {
  const dir = digestDir(reportsBase, await layoutDigest());
  const names = (await readdir(dir).catch(() => [])).filter((n) => n.endsWith('.json')).sort();
  assert.ok(names.length > 0, 'no retained layout report for the current layout sources: run `node scripts/source-evidence.mjs`');
  for (const name of names) {
    const report = JSON.parse(await readFile(new URL(name, dir), 'utf8'));
    assert.equal(report.checks.find((c) => c.name === layout.recvBubbleCheck)?.pass, true, `${name}: the received-bubble check ran and passed`);
    for (const theme of ['dark', 'light']) assert.equal(layout.recvBubbleVerdict(theme, report.measurements.recvBubble?.[theme]), true, `${name} ${theme}`);
  }
});
