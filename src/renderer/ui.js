'use strict';
// Desktop workspace (MSGR-13.1-DESKTOP). A classic deferred script wrapped so it adds no global. It has NO authority: no
// bridge call, storage, network or IPC. It only manages UI state as attributes the layout in workspace.css reads:
//   body[data-view]        "link" (the link screen, default) | "workspace" (rail + list/conversation/details) | "settings"
//                          (rail + the existing settings sections); the workspace is entered once this computer is
//                          linked, read from the MSGR-12.7-DESKTOP Conversations region becoming visible (sync.js shows
//                          it for requesting/receiving/applied). The view is sticky: an unlink resets every window.
//   #workspace[data-pane]  "list" | "conversation": below 640 px only one of them shows; opening a chat moves focus to
//                          Back (the focused row is hidden), Back returns to the list, closes an open details slide-over
//                          and keeps the selected row (aria-selected) so re-entering shows the same conversation.
//   #workspace[data-details] "open" | "closed": a column at >= 900 px, a slide-over below (open by default only where it
//                          is a column, re-applied on every resize across 900 px, so it never starts out covering the
//                          conversation).
//   html[data-theme]       the rail theme toggle ("light" | "dark"), defaulting to the OS mode; persisted per computer by
//                          appearance.js (MSGR-16.5-DESKTOP), never by this script, which relabels the toggle on every write.
// MSGR-12.13-DESKTOP: where #onboarding exists, the linked signal alone no longer opens the workspace. Its data-state
// (onboarding.js writes it from onboarding.status) decides: "onboarding" -> body[data-view] "onboarding" (only #onboarding
// shows; the rail cannot leave it), "done" -> the workspace, anything else (undecided: the phone's state has not applied yet)
// -> the link screen stays. #onboarding is hidden in every other view, so a linked account with a username never sees it.
// The linked-state regions (idle banner, Conversations, Messages, Updates, linked footer) are moved into the chat list while the
// workspace shows and put back exactly where they were otherwise, so their scripts keep working unchanged. Selecting a
// [role="option"] row in #chat-rows renders the conversation header from that row's data-* attributes; text is written
// with textContent only.
// MSGR-23.4-DESKTOP: body[data-view] "stories" (the rail's Stories entry: #stories shows, the workspace does not), entered
// only while nav#rail[data-stories="enabled"] (stories.js writes it from stories.status); the entry then carries
// aria-current="page", and a rail turning disabled while Stories shows (the switch went off) returns to the workspace.
(() => {
  const by = (id) => document.getElementById(id);
  const workspace = by('workspace');
  if (!workspace) return;
  const body = document.body, root = document.documentElement;
  const rows = by('chat-rows'), back = by('conversation-back'), toggle = by('details-toggle'), close = by('details-close');
  const chats = by('rail-chats'), settings = by('rail-settings'), theme = by('rail-theme'), sync = by('sync');
  const head = { avatar: by('conversation-avatar'), name: by('conversation-name'), verified: by('conversation-verified'),
    timerLine: by('conversation-timer-line'), timer: by('conversation-timer'), call: by('conversation-call'),
    pinned: by('conversation-pinned'), pinnedText: by('conversation-pinned-text'), pinnedCount: by('conversation-pinned-count'),
    composer: by('composer-field'), details: by('details-title') };
  const identity = by('conversation-identity');
  const write = (node, value) => { if (node.textContent !== value) node.textContent = value; };

  // Details column / slide-over: the default follows the 900 px breakpoint on load and on every crossing of it.
  const column = window.matchMedia('(min-width: 900px)'), stacked = window.matchMedia('(max-width: 639.98px)');
  const setDetails = (open) => { workspace.dataset.details = open ? 'open' : 'closed'; toggle.setAttribute('aria-expanded', String(open)); };
  setDetails(column.matches);
  column.addEventListener('change', () => setDetails(column.matches));
  toggle.addEventListener('click', () => setDetails(workspace.dataset.details !== 'open'));
  close.addEventListener('click', () => setDetails(false));

  // Selection: one selected row; Back changes the pane (and closes a slide-over) but never the selection, so it survives.
  const tints = ['orange', 'green', 'blue', 'purple'];
  let selected = null;
  /** The header's name and the labels built from it (MSGR-18.6-DESKTOP: also re-run when the selected row is renamed). */
  let shownTitle = null;
  const named = (d) => {
    const title = d.title || 'Unknown';
    shownTitle = title;
    write(head.name, title); head.avatar.setAttribute('aria-label', title);
    head.composer.setAttribute('placeholder', `Message ${title}`); head.composer.setAttribute('aria-label', `Message ${title}`);
    if (identity) identity.setAttribute('aria-label', d.kind === 'group' ? `Group info, ${title}` : `Contact info, ${title}`);
  };
  const open = (row) => {
    if (selected !== null && selected !== row) selected.setAttribute('aria-selected', 'false');
    selected = row; row.setAttribute('aria-selected', 'true');
    const d = row.dataset;
    named(d); write(head.avatar, d.initials || '');
    head.avatar.dataset.profileRef = d.ref || '';
    head.avatar.className = tints.includes(d.tint) ? `avatar tint-${d.tint}` : 'avatar';
    // MSGR-30.3-DESKTOP: the row's data-verified (chats.js, from chats.list) shows the header badge for a DIRECT chat only, never a group;
    // safety.js keeps the live say for a direct chat afterwards (it re-reads safety.status every few seconds).
    head.verified.hidden = !(d.verified === 'true' && d.kind === 'direct');
    write(head.timer, d.timer || ''); head.timerLine.hidden = !d.timer;
    write(head.call, d.call || ''); head.call.hidden = !d.call;
    write(head.pinnedText, d.pinned || ''); write(head.pinnedCount, d.pinnedCount || ''); head.pinned.hidden = !d.pinned;
    // MSGR-14.1-DESKTOP: the composer is a real field now; its prompt is the placeholder (as Desktop.dc.html), never its value.
    write(head.details, d.kind === 'group' ? 'Group details' : 'Details');
    workspace.dataset.selected = 'true'; workspace.dataset.pane = 'conversation';
    if (stacked.matches) back.focus();
  };
  rows.addEventListener('click', (event) => {
    const row = event.target.closest('[role="option"]');
    if (row !== null && row.parentNode === rows) open(row);
  });
  // MSGR-18.6-DESKTOP: chats.js repaints a row in place (a nickname saved or removed renames it); the open chat's header name
  // follows, only when the title really changed, and so do the avatar's initials and tint (its data-profile-ref is left alone).
  rows.addEventListener('msgr:chats', () => {
    if (selected === null || selected.parentNode !== rows || (selected.dataset.title || 'Unknown') === shownTitle) return;
    const d = selected.dataset;
    named(d); write(head.avatar, d.initials || '');
    head.avatar.className = tints.includes(d.tint) ? `avatar tint-${d.tint}` : 'avatar';
  });
  // MSGR-18.3-DESKTOP: the header's avatar and name block opens the details on a TRUSTED click / Enter / Space: a group's Group
  // info, as the details already show it, or (contact-profile.js, on the same activation) a direct chat's contact profile.
  if (identity) {
    const reveal = (event) => { if (event.isTrusted === true && selected !== null) setDetails(true); };
    identity.addEventListener('click', reveal);
    identity.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); reveal(event); } });
  }
  back.addEventListener('click', () => {
    workspace.dataset.pane = 'list'; if (!column.matches) setDetails(false);
    if (selected !== null) selected.focus();
  });
  // MSGR-33.14-DESKTOP: a selected chat whose row left #chat-rows (chats.js drops a row chats.list no longer lists: a disbanded group's
  // wipe, and also Delete, Block and Report of the open chat) CLOSES: no selection, so workspace.css hides the conversation and details and
  // shows the empty state; the pane returns to the list, no wiped text stays in the DOM (the transcript is emptied, the header name
  // cleared) and focus that sat in the closed conversation or on the removed row goes to New message. A row moved in place stays a child.
  const transcript = by('transcript'), newMessage = by('new-message'), conversation = by('conversation');
  new MutationObserver(() => {
    if (selected === null || selected.parentNode === rows) return;
    const lost = selected.contains(document.activeElement) || (conversation !== null && conversation.contains(document.activeElement)) || document.activeElement === body;
    selected = null; delete workspace.dataset.selected; workspace.dataset.pane = 'list';
    if (transcript !== null) transcript.replaceChildren();
    write(head.name, '');
    if (lost) (newMessage !== null && !newMessage.disabled ? newMessage : rows).focus();
  }).observe(rows, { childList: true });

  // Theme toggle over the generated tokens.css html[data-theme] override.
  const light = window.matchMedia('(prefers-color-scheme: light)');
  const effective = () => root.dataset.theme || (light.matches ? 'light' : 'dark');
  const label = () => theme.setAttribute('aria-label', effective() === 'light' ? 'Switch to dark mode' : 'Switch to light mode');
  theme.addEventListener('click', () => { root.dataset.theme = effective() === 'light' ? 'dark' : 'light'; label(); });
  light.addEventListener('change', label);
  // The label's ONE owner (MSGR-16.5-DESKTOP): any other html[data-theme] write (settings-sections.js, appearance.js) relabels it here.
  new MutationObserver(label).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
  label();

  // Views. Each moved region leaves a comment marker at home, so it returns to the exact place it came from.
  // MSGR-11.70-DESKTOP: the Updates region too, since the workspace view hides main.link-page (workspace.css shows it there
  // only as the update prompt).
  const placed = [['idle-banner', 'ws-banner-slot'], ['sync', 'ws-sync-slot'], ['delivery', 'ws-delivery-slot'], ['update', 'ws-update-slot'],
    ['idle-footer', 'ws-footer-slot']]
    .map(([id, slot]) => ({ node: by(id), slot: by(slot) })).filter((p) => p.node !== null && p.slot !== null)
    .map((p) => { const mark = document.createComment(p.node.id); p.node.parentNode.insertBefore(mark, p.node); return { ...p, mark }; });
  const onboarding = by('onboarding'), storiesView = by('stories'), storiesEntry = by('rail-stories'), rail = by('rail');
  const setView = (view) => {
    if (body.dataset.view === view) return;
    body.dataset.view = view;
    if (onboarding !== null) onboarding.hidden = view !== 'onboarding';
    if (storiesView !== null) storiesView.hidden = view !== 'stories';
    if (storiesEntry !== null) storiesEntry.setAttribute('aria-current', view === 'stories' ? 'page' : 'false');
    for (const p of placed) {
      if (view === 'workspace') p.slot.appendChild(p.node); else p.mark.parentNode.insertBefore(p.node, p.mark.nextSibling);
    }
    chats.setAttribute('aria-current', view === 'workspace' ? 'page' : 'false');
    settings.setAttribute('aria-current', view === 'settings' ? 'page' : 'false');
  };
  const linked = () => sync !== null && !sync.hidden;
  // MSGR-12.13-DESKTOP: the onboarding route; without #onboarding (no onboarding script on the page) it is always done.
  const route = () => (onboarding === null ? 'done' : onboarding.dataset.state);
  const routed = () => body.dataset.view !== 'onboarding' && route() === 'done';
  const follow = () => {
    const view = body.dataset.view, state = route();
    if (view === 'onboarding') { if (state === 'done') setView('workspace'); return; }
    if (view === 'link' && linked() && (state === 'onboarding' || state === 'done')) setView(state === 'onboarding' ? 'onboarding' : 'workspace');
  };
  chats.addEventListener('click', () => { if (linked() && routed()) setView('workspace'); });
  settings.addEventListener('click', () => { if (linked() && routed()) setView('settings'); });
  const storiesOn = () => rail !== null && rail.dataset.stories === 'enabled';
  if (storiesEntry !== null) storiesEntry.addEventListener('click', () => { if (linked() && routed() && storiesOn()) setView('stories'); });
  if (rail !== null) new MutationObserver(() => { if (body.dataset.view === 'stories' && !storiesOn()) setView('workspace'); })
    .observe(rail, { attributes: true, attributeFilter: ['data-stories'] });
  if (sync !== null) new MutationObserver(follow).observe(sync, { attributes: true, attributeFilter: ['hidden'] });
  if (onboarding !== null) new MutationObserver(follow).observe(onboarding, { attributes: true, attributeFilter: ['data-state'] });
  follow();
})();
