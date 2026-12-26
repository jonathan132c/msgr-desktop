// TEST BUILD ONLY (MSGR-13.11-DESKTOP): the FROZEN inventory of the workspace dialogs, menus and touch controls the accessibility
// proofs walk. It is data, not logic; test/workspace-a11y-ui.test.mjs checks it against the production src/renderer/index.html in BOTH
// directions (every id exists with the stated kind, and no aria-modal dialog / role=menu of the page is missing from it), so a dialog
// added by a later ticket is red here until it is listed with its own proof.
//
// MODAL (aria-modal="true"): focus must not leave while open (src/renderer/focus-trap.js), and the owner returns focus on close.
export const modals = [
  'app-lock', 'pin-replace', 'reaction-picker', 'viewer', 'view-once', 'folder-delete-confirm', 'chat-delete-confirm', 'report-confirm',
  'message-delete-confirm', 'block-confirm', 'group-leave-confirm', 'group-disband-confirm', 'group-invite-confirm', 'group-join-dialog',
  'group-add-dialog', 'story-discard', 'story-list-new',
  // story-compose carries aria-modal on its inner panel, not on the hidden <section> wrapper.
  'story-compose-panel',
];
// NON-MODAL (no aria-modal): anchored popovers and inline confirms the design draws beside the workspace. They are NOT trapped: their
// correctness is Escape + focus returned to the opener, which the owner's own suite proves (named here, checked to exist and to mention Escape).
export const nonModal = [
  { id: 'picker', proof: 'test/chats-capability.test.mjs' },
  { id: 'group-create', proof: 'test/groups-ui.test.mjs' },
  { id: 'requests', proof: 'test/requests-ui.test.mjs' },
  { id: 'nickname-sheet', proof: 'test/nickname-ui.test.mjs' },
  { id: 'unlink-dialog', proof: null }, // an inline confirm inside Settings, in the page flow: nothing to trap
];
// MENUS (role=menu): arrow roving, Escape closes and returns focus to the opener (the owners' own suites).
export const menus = [
  { id: 'row-menu', proof: 'test/chat-actions-ui.test.mjs' }, { id: 'folder-menu', proof: 'test/folders-ui.test.mjs' },
  { id: 'quote-menu', proof: 'test/quote-ui.test.mjs' }, { id: 'message-menu', proof: 'test/message-edit-ui.test.mjs' },
  { id: 'timer-menu', proof: 'test/disappearing-ui.test.mjs' }, { id: 'story-menu', proof: 'test/story-viewer-ui.test.mjs' },
  { id: 'mute-menu', proof: 'test/chat-mute-ui.test.mjs' },
];
// RUNTIME-NAMED: markup that is empty until its owner script writes the name (a count, a chat title, a confirm's action word). The
// test checks that the owner script reads the node and writes its text / aria-label; the written copy is the owner's own suite's.
export const runtimeNamed = [
  { id: 'chat-requests', owner: 'chats.js', writes: /requests\.(textContent|setAttribute)|write\(requests/ },
  { id: 'conversation-call', owner: 'ui.js', writes: /write\(head\.call/ },
  { id: 'conversation-pinned-open', owner: 'pins.js', writes: /open\.setAttribute\('aria-label'/ },
  { id: 'group-disband-confirm', owner: 'groups-members.js', writes: /disbandTitle\.textContent =/ },
  { id: 'group-invite-confirm', owner: 'group-invite.js', writes: /confirmTitle\.textContent/ },
  // MSGR-16.8-DESKTOP: both switches are labelled by spans background.js fills with main's copy (background.status label / loginLabel).
  { id: 'background-switch', owner: 'background.js', writes: /rows\[0\]\.label\.textContent = str\(s\.label\)/ },
  { id: 'background-login', owner: 'background.js', writes: /rows\[1\]\.label\.textContent = str\(s\.loginLabel\)/ },
];
// TOUCH controls (44 px, Desktop.dc.html: New message 44, Search in chat 44, Add attachment 48, the 44 px quiet buttons). Every other
// interactive control is a desktop pointer control with the 32 px minimum (design/tokens hitTarget.desktop).
export const touchFloor = 44;
export const desktopFloor = 32;
// Successor-owned controls: later tickets own their accessible behaviour (the ticket's boundary). Named so the exclusion is never silent.
export const successorOwned = [
  { what: 'aggregate release accessibility certification, every OS and real screen readers', owner: 'MSGR-16.14-DESKTOP' },
  { what: 'the tray icon and its menu', owner: 'MSGR-16.8-DESKTOP' },
  { what: 'Group details > Mentions only', owner: 'MSGR-16.7-DESKTOP' },
];
