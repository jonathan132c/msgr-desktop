// TEST BUILD ONLY (MSGR-15.6-DESKTOP): the PRODUCTION renderer scripts src/renderer/groups.js, groups-members.js and groups-add.js (verbatim,
// in index.html's defer order) in one vm context over fixtures/settings/dom.mjs and the shipped index.html's #chat-list, #details
// (#group-members with its #group-add button), the page-level confirms, #group-live and #group-add-dialog (fixtures/groups/groups-ui.mjs
// loadGroupsUi with `add`). Every bridge call is answered by the production dispatcher over the handler table the test passes
// (fixtures/groups/state.mjs: the production group and member services). Clicks are trusted unless `untrusted`; the page's timers are a
// controlled list fired by tick(); every wait is bounded and named.
import { loadGroupsUi } from './groups-ui.mjs';

export async function loadAddUi(handlers) {
  const ui = await loadGroupsUi(handlers, { members: true, add: true });
  const dialog = ui.by('group-add-dialog');
  /** The rows shown on the current tab: name, line, aria-checked, aria-disabled (the strings the page wrote) and the node. */
  const rows = () => ui.by('group-add-list').children.map((r) => ({ node: r, ref: r.dataset.ref, name: r.children[1].children[0].textContent, line: r.children[1].children[1].textContent,
    checked: r.getAttribute('aria-checked'), disabled: r.getAttribute('aria-disabled') }));
  const row = (name, line) => rows().find((r) => r.name === name && (line === undefined || r.line === line));
  /** The Selected pane's chips as [name, remove button label]. */
  const chips = () => ui.by('group-add-chips').children.map((c) => [c.children[1].textContent, c.children[2].getAttribute('aria-label')]);
  const key = (node, k, fields = {}) => ui.dom.dispatch(typeof node === 'string' ? ui.by(node) : node, 'keydown', { key: k, ...fields });
  /** Lists `ref` as the one group row, opens it as the page does, and waits for the first roster read. */
  const openGroup = async (title, ref, kind = 'group') => { ui.setRows([{ ref, title, kind }]); ui.open(title); await ui.idle('roster read'); };
  const addButton = () => ui.by('group-add');
  const state = () => dialog.dataset.state;
  const focused = () => ui.dom.document.activeElement;
  return { ...ui, dialog, rows, row, chips, key, openGroup, addButton, state, focused };
}
