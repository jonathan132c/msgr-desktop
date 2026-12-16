// TEST BUILD ONLY (MSGR-15.5-DESKTOP): the PRODUCTION renderer scripts src/renderer/groups.js, groups-members.js and group-invite.js (verbatim,
// in index.html's defer order) in one vm context over fixtures/settings/dom.mjs and the shipped index.html's #chat-list (with #group-join),
// #details (#group-info, #group-members with the Invite link row and the #group-invite panel), the page-level confirms and #group-live
// (fixtures/groups/groups-ui.mjs loadGroupsUi with `members` and `invite`). Every bridge call is answered by the production dispatcher over
// the handler table the test passes (fixtures/groups/state.mjs: the production group, member and invite services). Clicks are trusted
// unless `untrusted`; the page's timers are a controlled list fired by tick(); every wait is bounded and named.
import { loadGroupsUi } from './groups-ui.mjs';

export async function loadInviteUi(handlers) {
  const ui = await loadGroupsUi(handlers, { members: true, invite: true });
  /** The details card's Invite link row text ('' while not shown). */
  const row = () => ui.by('group-invite-value').textContent;
  /** The admin panel as shown: which controls are visible. */
  const panel = () => ({ hidden: ui.by('group-invite').hidden, link: ui.by('group-invite-link').hidden ? '' : ui.by('group-invite-link').value,
    create: !ui.by('group-invite-create').hidden, reset: !ui.by('group-invite-reset').hidden, disable: !ui.by('group-invite-disable').hidden,
    approval: ui.by('group-invite-approval').getAttribute('aria-checked') });
  /** A keydown, trusted unless `untrusted` (a script-made event, as click's). */
  const key = (node, k, { untrusted = false } = {}) => ui.dom.dispatch(typeof node === 'string' ? ui.by(node) : node, 'keydown', { key: k, isTrusted: !untrusted });
  return { ...ui, row, panel, key };
}
