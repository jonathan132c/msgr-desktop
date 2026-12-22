// TEST BUILD ONLY (MSGR-14.14-DESKTOP): the view-once dialog's share of fixtures/chats/chats-ui.mjs, kept here so that file does not grow
// (its fake DOM is passed in). `viewOnceNodes` is index.html's #view-once after the image viewer (hidden, data-state closed; Try again,
// the canvas and the note hidden); `runViewOnce` logs every #view-once data-state write with what the dialog then SHOWS (signals.viewOnce)
// and runs the production script; a source of '' (a pre-fix renderer) runs nothing.
import vm from 'node:vm';

export function viewOnceNodes({ element, tree, byId }) {
  const dialog = tree(element('div', 'view-once'), tree(element('div'), element('h2', 'view-once-title'), element('button', 'view-once-retry'), element('button', 'view-once-close')),
    tree(element('div', 'view-once-stage'), element('canvas', 'view-once-canvas')), element('p', 'view-once-note'));
  dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true'); dialog._hidden = true; dialog.dataset.state = 'closed';
  for (const id of ['view-once-retry', 'view-once-canvas', 'view-once-note']) byId.get(id)._hidden = true;
  return dialog;
}

export function runViewOnce({ byId, watch, signals, context, source }) {
  signals.viewOnce = [];
  const node = byId.get('view-once') ?? null;
  const show = () => (node ? { state: node.dataset.state, step: node.dataset.step, open: !node.hidden, note: byId.get('view-once-note').hidden ? null : byId.get('view-once-note').textContent,
    canvas: byId.get('view-once-canvas').hidden ? null : [byId.get('view-once-canvas').width, byId.get('view-once-canvas').height], retry: !byId.get('view-once-retry').hidden } : null);
  if (node) watch(node, signals.viewOnce, show);
  if (node && source !== '') vm.runInContext(source, context);
  return show;
}
