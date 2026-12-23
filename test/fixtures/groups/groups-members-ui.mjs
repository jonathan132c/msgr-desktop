// TEST BUILD ONLY (MSGR-15.4-DESKTOP): the PRODUCTION renderer scripts src/renderer/groups.js and src/renderer/groups-members.js
// (verbatim, in index.html's defer order) in one vm context over fixtures/settings/dom.mjs and the shipped index.html's #chat-list,
// #details (#group-info with #group-members), the page-level #group-leave-confirm and #group-live (fixtures/groups/groups-ui.mjs
// loadGroupsUi with `members`). Every bridge call is answered by the production dispatcher over the handler table the test passes
// (fixtures/groups/state.mjs: the production group and member services). Clicks are trusted unless `untrusted`; the page's
// timers are a controlled list fired by tick(); every wait is bounded and named.
import { loadGroupsUi } from './groups-ui.mjs';

export async function loadMembersUi(handlers) {
  const ui = await loadGroupsUi(handlers, { members: true });
  /** The roster rows as shown: [name, role word, action button texts]. */
  const roster = () => ui.by('group-members-list').children.map((li) => [li.children[0].textContent, li.children[1].textContent,
    li.children.slice(2).map((b) => b.textContent)]);
  /** The permission rows as shown: [permission, shown text, change button visible]. */
  // MSGR-15.5-DESKTOP: the Invite link row (group-invite.js's) shares the card but is no permission row.
  const rules = () => ui.by('group-rules').children.filter((row) => row.dataset.permission !== undefined).map((row) => {
    const value = row.children.find((c) => c.className.includes('details-value')), change = row.children.find((c) => c.className.includes('group-rule-change'));
    return [row.dataset.permission, change.hidden ? value.textContent : change.textContent, !change.hidden];
  });
  /** A keydown on `node` (bubbling to the dialog's listener). */
  const key = (node, k) => ui.dom.dispatch(typeof node === 'string' ? ui.by(node) : node, 'keydown', { key: k });
  /** MSGR-13.9-DESKTOP: a right-click (contextmenu) on `node`, trusted unless `untrusted`, and a keydown with modifiers / the user's own flag. */
  const contextmenu = (node, { untrusted = false, ...fields } = {}) => ui.dom.dispatch(typeof node === 'string' ? ui.by(node) : node, 'contextmenu', { isTrusted: !untrusted, clientX: 1, clientY: 1, ...fields });
  const keyed = (node, init) => ui.dom.dispatch(typeof node === 'string' ? ui.by(node) : node, 'keydown', init);
  return { ...ui, roster, rules, key, contextmenu, keyed };
}
