// TEST BUILD ONLY (MSGR-30.3-DESKTOP): the part of the accessible name computation (W3C accname 1.2) the verified badge depends on,
// over the fake DOMs' nodes: an element that is aria-hidden="true", or sits under one, is not in the accessibility tree and has no
// name; otherwise aria-labelledby (the referenced nodes' names), then a non-empty aria-label, then, for a role that names from content
// (button, option, checkbox, link, menuitem, tab, ...) the names of its children in order (an aria-hidden child contributes nothing),
// with a text leaf contributing its text. A role=img without a label has no name here. Real Chromium's own AX tree is read
// separately, by test/layout/verified-badge.mjs, in Electron.
const fromContent = new Set(['button', 'option', 'checkbox', 'link', 'menuitem', 'tab', 'radio', 'switch', 'heading', 'cell', 'row']);
const attr = (node, name) => (typeof node.getAttribute === 'function' ? node.getAttribute(name) : node.attrs?.[name] ?? null);
const text = (node) => (node.children?.length ? '' : String(node.textValue ?? node.textContent ?? ''));

/** True when `node` or an ancestor is aria-hidden="true" (or hidden): out of the accessibility tree. */
export function excluded(node) {
  for (let at = node; at; at = at.parentNode) if (attr(at, 'aria-hidden') === 'true' || at.hidden === true) return true;
  return false;
}
const names = (node, byId, nested) => {
  if (attr(node, 'aria-hidden') === 'true' || node.hidden === true) return '';
  const labelled = attr(node, 'aria-labelledby');
  if (labelled && byId) return labelled.split(/\s+/).map((id) => (byId.get(id) ? names(byId.get(id), byId, true) : '')).join(' ').trim();
  const label = attr(node, 'aria-label');
  if (label && label.trim() !== '') return label.trim();
  const role = attr(node, 'role');
  if (role === 'img' && !nested) return '';
  if (!nested && !fromContent.has(role ?? '')) return '';
  const parts = [text(node), ...(node.children ?? []).map((child) => names(child, byId, true))];
  return parts.filter((part) => part !== '').join(' ').replace(/\s+/g, ' ').trim();
};
/** The accessible name of `node` ('' when excluded or unnamed). `byId` (optional) resolves aria-labelledby. */
export function accessibleName(node, byId = null) { return excluded(node) ? '' : names(node, byId, false); }
