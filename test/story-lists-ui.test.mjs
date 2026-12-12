// MSGR-23.22-DESKTOP (renderer; tests named MSGR-23.22): the custom lists in New story through the PRODUCTION story-compose.js over the
// shipped markup, with the production dispatcher, stories-boundary.ts, story-lists-boundary.ts, story-lists.ts and stories-post.ts behind
// the bridge (fixtures/stories/story-compose-ui.mjs `lists: true`: a Map-backed store, three accepted direct chats, a group and Note to
// Self). Element presence, text, attributes, focus and which aci each seal was made for are asserted here; the rows' and dialog's MEASURED
// geometry and colours are test/workspace-layout.test.mjs's, read from the Electron layout report (test/layout/story-compose.mjs).
// A controlled boundary (`handlers`) drives the failure answers a real store cannot be made to give.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { decodePeerDocument } from '../dist/main/messages-codec.js';
import { storiesBoundary } from '../dist/main/stories-boundary.js';
import { chatsOf, loadComposeUi } from './fixtures/stories/story-compose-ui.mjs';

// Read through the namespace, so this suite loads on a pre-fix base (no list boundary) and fails there on its assertions.
const boundaryModule = await import('../dist/main/story-lists-boundary.js').catch(() => ({}));
const storyListsBoundary = (...args) => boundaryModule.storyListsBoundary(...args);
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const [alice, erin, fay] = chatsOf.map((c) => c.aci);
const textIn = (ui, node, cls) => ui.dom.all(node).find((n) => n.className === cls)?.textContent;
/** The compose dialog open over `lists: true`, with `saved` ([name, [chat titles]]) lists already in the store. */
async function opened(saved = [], options = {}) {
  const ui = await loadComposeUi({ lists: true, ...options });
  for (const [name, titles] of saved) {
    const rows = ui.service.candidates().rows;
    assert.equal((await ui.service.create(name, titles.map((t) => rows.find((r) => r.name === t).ref))).state, 'saved');
  }
  ui.click(ui.by('stories-mine')); await ui.idle('opened');
  return ui;
}
const stub = (over = {}) => {
  const cand = [{ ref: 'a'.repeat(32), name: 'Alice' }, { ref: 'b'.repeat(32), name: 'Bo' }], view = (rows) => ({ rows, current: () => true });
  return { lists: () => view([]), candidates: () => view(cand), revision: () => 0, resolve: () => null, settled: async () => {}, create: async () => ({ state: 'saved', ref: 'c'.repeat(32) }), ...over };
};
const controlled = (service, poster = null) => Object.freeze({ ...storiesBoundary(() => null, () => poster), ...storyListsBoundary(() => service) });
const openList = async (ui) => { ui.click(ui.by('story-audience-new')); await ui.idle('list dialog opened'); };

test('MSGR-23.22 AC1 (renderer): Send to shows Close friends / Custom list · 2 people and posts to it, sealing for exactly those two', async () => {
  const ui = await opened([['Close friends', ['Alice Liddell', 'fay.11']]]);
  const [row, ...more] = ui.listRows(), ref = ui.service.lists().rows[0].ref;
  assert.deepEqual(more, [], 'one list, one row');
  assert.equal(ui.by('story-audience').getAttribute('role'), 'radiogroup'); assert.equal(ui.by('story-audience').dataset.lists, '1');
  assert.equal(ui.by('story-audience').children[0], ui.by('story-audience-mine'), 'My story stays first');
  assert.deepEqual([row.getAttribute('role'), row.getAttribute('aria-checked'), row.getAttribute('tabindex'), row.dataset.audience], ['radio', 'false', '-1', ref]);
  assert.match(ref, /^[0-9a-f]{32}$/);
  assert.equal(textIn(ui, row, 'story-audience-name'), 'Close friends'); assert.equal(textIn(ui, row, 'story-audience-sub'), 'Custom list · 2 people');
  assert.equal(row.className, 'story-audience-row', 'the same row vocabulary as My story');
  assert.equal(ui.by('story-audience-mine').dataset.audience, 'my-story'); assert.equal(ui.by('story-audience-mine').getAttribute('aria-checked'), 'true');
  ui.click(row, { untrusted: true });
  assert.equal(row.getAttribute('aria-checked'), 'false', 'a script-made click selects nothing');
  ui.click(row);
  assert.deepEqual([row.getAttribute('aria-checked'), row.getAttribute('tabindex'), ui.by('story-audience-mine').getAttribute('aria-checked'), ui.by('story-audience-mine').getAttribute('tabindex')], ['true', '0', 'false', '-1']);
  assert.equal(ui.document.activeElement, row);
  ui.type('Moving day is Sunday.'); ui.click(ui.by('story-post')); await ui.idle('posted to the list');
  assert.equal(ui.posts().length, 1); assert.equal(ui.posts()[0].payload.audience, ref, 'exactly one stories.post, to the list\'s ref');
  assert.deepEqual([...ui.acis].sort(), [alice, fay].sort(), 'the lane sealed for the two members only');
  assert.equal(decodePeerDocument(ui.docs[0]).text.body, 'Moving day is Sunday.');
  assert.equal(ui.by('story-compose').hidden, true, 'posted: closed');
});

test('MSGR-23.22 AC1 (renderer): My story still posts to My story: the audience is my-story and every accepted chat is sealed for', async () => {
  const ui = await opened([['Close friends', ['Alice Liddell', 'fay.11']]]);
  ui.type('Hello'); ui.click(ui.by('story-post')); await ui.idle('posted to My story');
  assert.equal(ui.posts()[0].payload.audience, 'my-story');
  assert.deepEqual([...ui.acis].sort(), [alice, erin, fay].sort());
});

test('MSGR-23.22 AC1 (renderer): with no bridge, or a bridge that refuses the list channels, no list row appears and nothing throws', async () => {
  for (const options of [{ bridge: false }, { handlers: Object.freeze({}) }]) {
    const ui = await opened([], options);
    assert.equal(ui.listRows().length, 0); assert.equal(ui.by('story-audience').dataset.lists, '0');
    assert.equal(ui.by('story-audience-mine').getAttribute('aria-checked'), 'true');
    await openList(ui);
    assert.equal(ui.by('story-list-new').hidden, false); assert.equal(ui.people().length, 0);
    assert.equal(ui.by('story-list-empty').hidden, false, 'nothing to offer: said, not blank');
    assert.equal(ui.by('story-list-save').disabled, true);
  }
  const ui = await opened();
  assert.equal(ui.listRows().length, 0, 'no saved list: only My story'); assert.equal(ui.by('story-audience').dataset.lists, '0');
});

test('MSGR-23.22 AC1 (renderer): arrows (wrapping), Home and End select among the rows, selection follows focus with a roving tabindex, and closing reselects My story', async () => {
  const ui = await opened([['Close friends', ['Alice Liddell']], ['Work', ['Erin Vale']]]);
  const [mine, a, b] = [ui.by('story-audience-mine'), ...ui.listRows()];
  const state = () => [mine, a, b].map((r) => `${r.getAttribute('aria-checked')}/${r.getAttribute('tabindex')}`);
  assert.deepEqual(state(), ['true/0', 'false/-1', 'false/-1']);
  mine.focus(); ui.key('ArrowDown');
  assert.deepEqual(state(), ['false/-1', 'true/0', 'false/-1']); assert.equal(ui.document.activeElement, a);
  ui.key('ArrowRight'); assert.equal(ui.document.activeElement, b);
  ui.key('ArrowDown'); assert.equal(ui.document.activeElement, mine, 'wraps to My story');
  ui.key('ArrowUp'); assert.equal(ui.document.activeElement, b, 'wraps to the last list');
  ui.key('Home'); assert.equal(ui.document.activeElement, mine); ui.key('End'); assert.equal(ui.document.activeElement, b);
  ui.key('ArrowLeft'); assert.equal(ui.document.activeElement, a);
  assert.deepEqual(state(), ['false/-1', 'true/0', 'false/-1']);
  ui.type('Hi'); ui.key('Escape'); ui.click(ui.by('story-discard-confirm'));
  assert.equal(ui.by('story-compose').hidden, true); assert.equal(ui.listRows().length, 0, 'closed: the rows are gone');
  ui.click(ui.by('stories-mine')); await ui.idle('reopened');
  assert.equal(ui.by('story-audience-mine').getAttribute('aria-checked'), 'true', 'My story again');
  assert.equal(ui.listRows().length, 2, 'the lists are asked again on every open');
});

test('MSGR-23.22 AC2: a trusted click on New custom list opens the dialog and its checkbox rows are exactly the main-process candidates, in order', async () => {
  const ui = await opened();
  const button = ui.by('story-audience-new'), dialog = ui.by('story-list-new');
  assert.deepEqual([button.tagName, button.getAttribute('aria-haspopup'), button.getAttribute('aria-controls'), button.textContent], ['BUTTON', 'dialog', 'story-list-new', 'New custom list']);
  assert.equal(button.className, 'story-audience-new', 'its own class: `.story-audience-row` stays the radio rows');
  assert.equal(dialog.hidden, true);
  ui.click(button, { untrusted: true }); assert.equal(dialog.hidden, true, 'a script-made click opens nothing');
  await openList(ui);
  assert.equal(dialog.hidden, false); assert.equal(dialog.dataset.state, 'open'); assert.equal(ui.document.activeElement, ui.by('story-list-name'));
  assert.deepEqual([dialog.getAttribute('role'), dialog.getAttribute('aria-modal'), dialog.getAttribute('aria-labelledby'), ui.by('story-list-title').textContent], ['dialog', 'true', 'story-list-title', 'New custom list']);
  assert.deepEqual([ui.by('story-list-name').getAttribute('aria-label'), ui.by('story-list-name').getAttribute('maxlength')], ['List name', '256']);
  assert.deepEqual([ui.by('story-list-people').getAttribute('role'), ui.by('story-list-people').getAttribute('aria-label')], ['group', 'People']);
  const offered = ui.service.candidates().rows;
  assert.deepEqual(ui.people().map((r) => r.textContent), offered.map((r) => r.name), 'the same names in the same order as stories.listCandidate');
  assert.deepEqual(ui.people().map((r) => r.dataset.ref), offered.map((r) => r.ref));
  assert.deepEqual(ui.people().map((r) => r.textContent), ['Alice Liddell', 'Erin Vale', 'fay.11'], 'accepted direct conversations only: no group, no Note to Self');
  assert.ok(ui.people().every((r) => r.getAttribute('role') === 'checkbox' && r.getAttribute('aria-checked') === 'false' && r.getAttribute('tabindex') === '0'));
  assert.equal(ui.by('story-list-empty').hidden, true); assert.equal(ui.by('story-list-save').disabled, true);
  assert.deepEqual([ui.by('story-list-cancel').textContent, ui.by('story-list-save').textContent], ['Cancel', 'Save']);
});

test('MSGR-23.22 AC2: with no accepted direct conversation the dialog says "No chats to add yet." and cannot save', async () => {
  const ui = await opened([], { handlers: controlled(stub({ candidates: () => ({ rows: [], current: () => true }) })) });
  await openList(ui);
  assert.equal(ui.people().length, 0); assert.equal(ui.by('story-list-empty').hidden, false); assert.equal(ui.by('story-list-empty').textContent, 'No chats to add yet.');
  ui.typeName('Close friends'); assert.equal(ui.by('story-list-save').disabled, true);
});

test('MSGR-23.22 AC2: Save needs a non-blank name and a checked row; a trusted Save sends ONE createList (trimmed name, the checked refs), then closes and selects the new row', async () => {
  const ui = await opened();
  await openList(ui);
  const save = ui.by('story-list-save'), [a, e, f] = ui.people();
  ui.typeName('  Close friends  '); assert.equal(save.disabled, true, 'a name alone is not enough');
  a.focus(); ui.key(' '); assert.equal(a.getAttribute('aria-checked'), 'true', 'Space checks the focused row'); assert.equal(save.disabled, false);
  ui.key(' '); assert.equal(a.getAttribute('aria-checked'), 'false'); assert.equal(save.disabled, true, 'unchecked again: nothing to save');
  ui.click(a, { untrusted: true }); assert.equal(a.getAttribute('aria-checked'), 'false', 'a script-made click checks nothing');
  ui.click(a); ui.click(f); ui.click(e); ui.click(e);
  assert.deepEqual([a, e, f].map((r) => r.getAttribute('aria-checked')), ['true', 'false', 'true']);
  ui.typeName('   '); assert.equal(save.disabled, true, 'a blank name'); ui.typeName('  Close friends  '); assert.equal(save.disabled, false);
  ui.click(save, { untrusted: true }); await ui.idle('untrusted save');
  assert.equal(ui.calls.filter((c) => c.channel === 'stories.createList').length, 0, 'a script-made click saves nothing');
  ui.click(save);
  assert.equal(ui.by('story-list-new').dataset.state, 'saving'); assert.equal(save.disabled, true, 'one save at a time');
  ui.click(save);
  await ui.idle('saved');
  const saves = ui.calls.filter((c) => c.channel === 'stories.createList');
  assert.equal(saves.length, 1, 'exactly one createList');
  assert.deepEqual(saves[0].payload, { name: 'Close friends', refs: `${a.dataset.ref} ${f.dataset.ref}` });
  assert.equal(ui.by('story-list-new').hidden, true); assert.equal(ui.by('story-list-new').dataset.state, 'closed'); assert.equal(ui.by('story-list-new').dataset.saves, '1');
  const [row] = ui.listRows();
  assert.equal(ui.listRows().length, 1); assert.equal(textIn(ui, row, 'story-audience-name'), 'Close friends'); assert.equal(textIn(ui, row, 'story-audience-sub'), 'Custom list · 2 people');
  assert.equal(row.getAttribute('aria-checked'), 'true', 'the new list is selected'); assert.equal(ui.by('story-audience-mine').getAttribute('aria-checked'), 'false');
  assert.equal(ui.document.activeElement, row, 'and focused');
  assert.equal(ui.by('story-audience').dataset.lists, '1');
  ui.type('First story'); ui.click(ui.by('story-post')); await ui.idle('posted');
  assert.equal(ui.posts()[0].payload.audience, row.dataset.audience);
  assert.deepEqual([...ui.acis].sort(), [alice, fay].sort());
  ui.click(ui.by('stories-mine')); await ui.idle('reopened'); await openList(ui);
  assert.equal(ui.by('story-list-name').value, '', 'a reopened dialog starts empty'); assert.ok(ui.people().every((r) => r.getAttribute('aria-checked') === 'false'));
});

test('MSGR-23.22 AC2: Cancel and Escape close the list dialog sending nothing, focus returns to New custom list; Ctrl/Cmd+Enter posts nothing while it is open', async () => {
  const ui = await opened();
  ui.type('Hello');
  for (const close of ['cancel', 'escape']) {
    await openList(ui);
    ui.typeName('Draft list'); ui.click(ui.people()[0]);
    ui.key('Enter', { ctrlKey: true }); ui.key('Enter', { metaKey: true }); await ui.idle('ctrl+enter in the list dialog');
    assert.equal(ui.posts().length, 0, 'Ctrl/Cmd+Enter does nothing while the list dialog is open');
    if (close === 'cancel') ui.click(ui.by('story-list-cancel')); else ui.key('Escape');
    assert.equal(ui.by('story-list-new').hidden, true, close); assert.equal(ui.by('story-compose').hidden, false, `${close}: the story stays`);
    assert.equal(ui.document.activeElement, ui.by('story-audience-new'), `${close}: focus returns to New custom list`);
    assert.equal(ui.by('story-text').value, 'Hello');
  }
  assert.equal(ui.calls.filter((c) => c.channel === 'stories.createList').length, 0, 'nothing was saved');
  await openList(ui); assert.equal(ui.by('story-list-name').value, '', 'closing discards what was typed');
  ui.key('Escape'); ui.key('Escape');
  assert.equal(ui.by('story-discard').hidden, false, 'the second Escape reaches the story: discard asks');
});

test('MSGR-23.22 AC2: Tab wraps inside the dialog on top: the list dialog over the story, the discard confirm over both; a press that left focus on the body still lands inside', async () => {
  const ui = await opened();
  await openList(ui);
  ui.typeName('Friends'); ui.click(ui.people()[0]);
  const inside = () => ui.by('story-list-new').contains(ui.document.activeElement);
  const name = ui.by('story-list-name'), cancel = ui.by('story-list-cancel'), save = ui.by('story-list-save');
  assert.equal(save.disabled, false);
  save.focus(); ui.key('Tab'); assert.equal(ui.document.activeElement, name); assert.ok(inside());
  ui.key('Tab', { shiftKey: true }); assert.equal(ui.document.activeElement, save, 'Shift+Tab from the first control wraps to the last');
  ui.document.activeElement = ui.document.body; ui.key('Tab'); assert.equal(ui.document.activeElement, name, 'from the body: the first control of the list dialog');
  ui.document.activeElement = ui.document.body; ui.key('Tab', { shiftKey: true }); assert.ok(inside());
  ui.typeName(''); assert.equal(save.disabled, true);
  cancel.focus(); ui.key('Tab'); assert.equal(ui.document.activeElement, name, 'a disabled Save is not a stop: Cancel is the last control');
  assert.equal(ui.by('story-discard').hidden, true);
  // The order is discard > list dialog > story: were the confirm showing over the list dialog, Tab would wrap inside the confirm.
  ui.by('story-discard').hidden = false; ui.by('story-discard-confirm').focus(); ui.key('Tab');
  assert.equal(ui.document.activeElement, ui.by('story-discard-keep'), 'the discard confirm is on top');
  ui.key('Tab', { shiftKey: true }); assert.equal(ui.document.activeElement, ui.by('story-discard-confirm'));
});

test('MSGR-23.22 AC2: a failed save (unavailable, or a rejected call) says "Couldn\'t save the list." and keeps the name and the checks; a retry that lands closes it', async () => {
  let mode = 'unavailable', creates = 0;
  const service = stub({ create: async () => { creates++; if (mode === 'throw') throw new Error('story list refused'); return mode === 'unavailable' ? { state: 'unavailable', ref: '' } : { state: 'saved', ref: 'c'.repeat(32) }; } });
  const ui = await opened([], { handlers: controlled(service) });
  await openList(ui);
  const [a, b] = ui.people(), save = ui.by('story-list-save'), note = ui.by('story-list-note');
  assert.equal(note.textContent, ''); assert.equal(note.getAttribute('role'), 'alert', 'the failure line is an alert, as #story-link-note');
  ui.typeName('Close friends'); ui.click(a); ui.click(b);
  for (const next of ['unavailable', 'throw']) {
    mode = next; ui.click(save); await ui.idle(`save ${next}`);
    assert.equal(note.textContent, "Couldn't save the list.", next); assert.equal(ui.by('story-list-new').dataset.state, 'failed');
    assert.equal(ui.by('story-list-new').hidden, false, `${next}: the dialog stays`); assert.equal(ui.by('story-list-name').value, 'Close friends', 'the name is kept');
    assert.deepEqual([a, b].map((r) => r.getAttribute('aria-checked')), ['true', 'true'], 'the checks are kept'); assert.equal(save.disabled, false, 'and Save can try again');
    assert.equal(ui.by('story-list-new').getAttribute('aria-busy'), null);
  }
  assert.equal(ui.by('story-list-new').dataset.saves, '2'); assert.equal(creates, 2, 'each attempt was one createList');
  mode = 'saved'; ui.click(save); await ui.idle('saved at last');
  assert.equal(ui.by('story-list-new').hidden, true); assert.equal(note.textContent, '');
});

test('MSGR-11.242 N1: #story-list-note is an alert, so "Couldn\'t save the list." is announced; Save stays described by it', async () => {
  let mode = 'unavailable'; const seen = [];
  const ui = await opened([], { handlers: controlled(stub({ create: async () => { seen.push(ui.by('story-list-note').textContent); if (mode === 'throw') throw new Error('story list refused'); return { state: 'unavailable', ref: '' }; } })) });
  await openList(ui);
  const note = ui.by('story-list-note'), save = ui.by('story-list-save'), [a] = ui.people();
  assert.equal(note.getAttribute('role'), 'alert'); assert.equal(note.getAttribute('aria-live'), null, 'the implicit assertive politeness, no override');
  assert.equal(save.getAttribute('aria-describedby'), 'story-list-note'); assert.equal(note.textContent, '', 'empty when the dialog opens');
  ui.typeName('Close friends'); ui.click(a);
  for (const next of ['unavailable', 'throw']) {
    mode = next; ui.click(save); await ui.idle(`save ${next}`);
    assert.equal(ui.by('story-list-note'), note, 'the same node'); assert.equal(note.textContent, "Couldn't save the list.", next);
  }
  assert.deepEqual(seen, ['', ''], 'each attempt clears the alert first, so every failure is a fresh insertion');
  assert.deepEqual(ui.dom.all(ui.by('story-list-new')).filter((n) => n.getAttribute?.('role') === 'alert'), [note], 'the one alert in the dialog');
  assert.equal(ui.by('story-link-note').getAttribute('role'), 'alert');
  const compose = ui.by('story-compose-note');
  assert.deepEqual(['role', 'aria-live', 'aria-atomic'].map((n) => compose.getAttribute(n)), ['status', 'polite', 'true']);
});

test('MSGR-23.22 AC1 (renderer): a refused post to a list fetches the lists again and drops the stale row', async () => {
  const first = { ref: 'd'.repeat(32), name: 'Old list', meta: 'Custom list · 2 people' }, second = { ref: 'e'.repeat(32), name: 'New list', meta: 'Custom list · 1 person' };
  let at = 0;
  const service = stub({ lists: () => ({ rows: [at++ === 0 ? first : second], current: () => true }) });
  const poster = { post: async () => 'refused' };
  const ui = await opened([], { handlers: controlled(service, poster) });
  assert.deepEqual(ui.listRows().map((r) => r.dataset.audience), [first.ref]);
  ui.click(ui.listRows()[0]); ui.type('Hi'); ui.click(ui.by('story-post')); await ui.idle('refused');
  assert.equal(ui.posts()[0].payload.audience, first.ref);
  assert.equal(ui.by('story-compose').dataset.state, 'failed'); assert.equal(ui.by('story-compose').hidden, false);
  assert.deepEqual(ui.listRows().map((r) => r.dataset.audience), [second.ref], 'the list was asked again; the stale ref is gone');
  assert.equal(ui.by('story-audience-mine').getAttribute('aria-checked'), 'true', 'My story is selected again');
  assert.equal(ui.by('story-text').value, 'Hi', 'the story is kept');
});

test('MSGR-23.22 AC3 (renderer): the list rows and dialog are the shipped markup and script: textContent only, no new script, no inline style, no native radio, a frozen preload channel list', async () => {
  const [html, source, preload, css] = await Promise.all([read('src/renderer/index.html'), read('src/renderer/story-compose.js'), read('src/preload/preload.cjs'), read('src/renderer/story-compose.css')]);
  assert.doesNotMatch(html, /type="radio"/); assert.doesNotMatch(html, /\sstyle=/i);
  assert.equal([...html.matchAll(/<script src="\.\/story-compose\.js" defer><\/script>/g)].length, 1, 'story-compose.js is still the one script of this dialog');
  assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML|localStorage|sessionStorage|indexedDB|fetch\(|XMLHttpRequest|WebSocket|require\(/);
  assert.match(source, /row\.dataset\.audience = ref;/); assert.match(source, /label\.textContent = name;/); assert.match(source, /title\.textContent = name;/);
  assert.match(source, /const bridge = \(\) => window\.msgr \?\? null/, 'the bridge is read at each call');
  for (const channel of ['stories.customLists', 'stories.customList', 'stories.listCandidates', 'stories.listCandidate', 'stories.createList']) assert.ok(preload.includes(`'${channel}'`), channel);
  assert.match(css, /\.story-audience-new \{[^}]*min-height: var\(--sc-row\);/); assert.match(css, /\.story-audience-new \{[^}]*border-top: var\(--sc-line\) solid var\(--color-line\);/);
  assert.match(css, /--sc-list-row: 56px;/); assert.match(css, /--sc-check: 22px;/); assert.match(css, /--sc-check-radius: 7px;/); assert.match(css, /--sc-check-border: 2px;/);
  assert.match(css, /\.story-candidate\[aria-checked="true"\] \.story-check \{[^}]*background: var\(--color-accent-fade\);/, 'a checked box takes the fade, never the flat accent');
});
