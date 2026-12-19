'use strict';

// MSGR-6.15-DESKTOP: the group photo, shown wherever the group appears: the avatar of each group row in the chat list, the
// conversation header's avatar while a group is selected, the Group details head's avatar while details are open and (MSGR-11.280-
// DESKTOP) the header avatar of each Multi preview column of a group. The poll sends the stamp it painted ('' unless every node of that
// group holds an attached painting of it) and main answers `unchanged` for a matching one, so a steady page moves no pixels; a canvas a
// text write detached asks with '' and is repainted. The
// initials the other scripts write stay as the fallback; this script only appends one canvas (decorative, aria-hidden) over
// them. Only protected, already-decoded thumbnail pixels cross the boundary (groups.avatar over window.msgr.invoke, the one
// authority this script holds): a `protected` answer (window hidden, screen locked, computer unlinked) withdraws every canvas,
// and `none`, `transport`, `decrypt` and `failed` clear that node back to its initials. Dropping a canvas also releases its
// backing store. Named gap: no artboard draws the group photo, so it fills the avatar's own box (.profile-pixels) and no tile
// is invented.
(() => {
  const by = (id) => document.getElementById(id);
  const rows = by('chat-rows'), header = by('conversation-avatar'), portrait = by('details-avatar'), workspace = by('workspace');
  const columns = by('columns'); // optional (MSGR-11.280-DESKTOP): a page without it shows no preview-column photos
  const bridge = window.msgr;
  if (!bridge || !rows || !header || !portrait || !workspace) return;
  const refPattern = /^[0-9a-f]{32}$/;
  const paintings = new Map();
  let generation = 0, pending = false, again = false, changed = false;

  function clear(node) {
    const old = paintings.get(node);
    if (!old) return;
    old.canvas.width = 0; old.canvas.height = 0; old.canvas.remove();
    paintings.delete(node); changed = true;
  }
  function paint(node, answer) {
    const old = paintings.get(node);
    if (old?.stamp === answer.stamp && old.canvas.parentNode === node) return; // chats.js / profile.js text writes detach a canvas: repaint
    clear(node);
    const { width, height, rgba, stamp } = answer;
    if (answer.state !== 'ready' || !Number.isInteger(width) || !Number.isInteger(height) || width < 1 || width > 160 || height < 1 || height > 160
      || typeof rgba !== 'string' || rgba.length !== Math.ceil((width * height * 4) / 3) * 4 || typeof stamp !== 'string') return;
    try {
      const bytes = Uint8ClampedArray.from(atob(rgba), (byte) => byte.charCodeAt(0));
      if (bytes.length !== width * height * 4) return;
      const canvas = document.createElement('canvas');
      canvas.className = 'profile-pixels group-pixels'; canvas.setAttribute('aria-hidden', 'true');
      canvas.width = width; canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context) return;
      const image = context.createImageData(width, height);
      image.data.set(bytes); context.putImageData(image, 0, 0);
      node.append(canvas); paintings.set(node, { stamp, canvas }); changed = true;
    } catch { /* a refused pixel buffer leaves the initials visible */ }
  }
  const withdraw = () => { generation++; for (const node of [...paintings.keys()]) clear(node); };
  const visible = () => !document.hidden && document.body.dataset.view === 'workspace';
  // Every node that may show a group photo now: [{node, ref}], deduplicated per node.
  function targets() {
    const groups = new Map();
    for (const row of rows.children) {
      const node = [...row.children].find((child) => refPattern.test(child.dataset.profileRef ?? ''));
      if (node && row.dataset.kind === 'group') groups.set(node.dataset.profileRef, node);
    }
    const list = [...groups].map(([ref, node]) => ({ node, ref }));
    const selected = header.dataset.profileRef ?? '';
    if (groups.has(selected)) {
      list.push({ node: header, ref: selected });
      if (workspace.dataset.details === 'open') list.push({ node: portrait, ref: selected });
    }
    // MSGR-11.280-DESKTOP: a Multi preview column's header avatar (multichat.js: section.column-preview[data-ref] > header > span.avatar) for a
    // listed group; the active column is #conversation-avatar's, already above.
    for (const column of columns?.children ?? []) {
      const ref = column.dataset.ref ?? '';
      if (!String(column.className).includes('column-preview') || !groups.has(ref)) continue;
      const head = [...column.children].find((child) => child.localName === 'header');
      const node = head && [...head.children].find((child) => String(child.className).includes('avatar'));
      if (node) list.push({ node, ref });
    }
    return list;
  }
  // MSGR-11.280-DESKTOP: does `node` still show a canvas painted with `stamp`? (a text write by chats.js / profile.js / multichat.js detaches it)
  const holds = (node, stamp) => { const p = paintings.get(node); return Boolean(p) && p.stamp === stamp && p.canvas.parentNode === node; };
  // The stamp this page can say it shows for `ref`: only when EVERY node of the ref holds the same attached painting, else '' (full pixels).
  function known(list, ref) {
    const mine = list.filter((t) => t.ref === ref), first = paintings.get(mine[0]?.node)?.stamp;
    return first && mine.every((t) => holds(t.node, first)) ? first : '';
  }
  async function refresh() {
    if (!visible()) { withdraw(); return; }
    if (pending) { again = true; return; } // asked mid-pass (a selection or details change): one more pass follows at once
    pending = true;
    const started = generation;
    try {
      const list = targets(), keep = new Set(list.map((t) => t.node));
      for (const node of [...paintings.keys()]) if (!keep.has(node)) clear(node);
      const refs = [...new Set(list.map((t) => t.ref))], answers = new Map();
      for (let i = 0; i < refs.length; i += 8) {
        const batch = refs.slice(i, i + 8);
        const got = await Promise.all(batch.map((ref) => bridge.invoke('groups.avatar', { ref, stamp: known(list, ref) }).catch(() => null)));
        if (started !== generation || !visible()) return;
        if (got.some((a) => a?.state === 'protected')) { withdraw(); return; }
        batch.forEach((ref, j) => answers.set(ref, got[j]));
      }
      for (const { node, ref } of list) {
        const answer = answers.get(ref);
        if (answer?.found === true && answer.state === 'ready') paint(node, answer);
        else if (answer?.found === true && answer.state === 'unchanged') { if (!holds(node, answer.stamp)) clear(node); } // kept: nothing moved; else the next pass asks with ''
        else clear(node);
      }
    } finally { // one pass at a time; a withdrawal mid-pass (generation moved) ends it at its next check
      pending = false;
      if (again) { again = false; void refresh(); }
    }
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) withdraw(); else { void refresh(); if (!timer) poll(); } });
  rows.addEventListener('msgr:chats', () => { void refresh(); });
  new MutationObserver(() => { void refresh(); }).observe(header, { attributes: true, attributeFilter: ['data-profile-ref'] });
  new MutationObserver(() => { void refresh(); }).observe(workspace, { attributes: true, attributeFilter: ['data-details'] });
  if (columns) new MutationObserver(() => { void refresh(); }).observe(columns, { childList: true }); // a preview column opened or closed
  new MutationObserver(() => { void refresh(); }).observe(document.body, { attributes: true, attributeFilter: ['data-view'] });
  // The poll stops while the page is hidden (visibilitychange restarts it) and backs off from 500 ms to 3 s while nothing
  // changes; main answers from its pixel cache, so a poll costs no download.
  let timer = 0, delay = 500;
  function poll() {
    timer = 0;
    if (document.hidden) return;
    timer = setTimeout(poll, delay);
    changed = false;
    void refresh().then(() => { delay = changed ? 500 : Math.min(delay * 2, 3000); });
  }
  poll();
})();
