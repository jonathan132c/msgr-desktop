'use strict';

// Only protected, already-decoded pixels cross this boundary. Dropping a portrait also releases its canvas backing store.
(() => {
  const by = (id) => document.getElementById(id);
  const rows = by('chat-rows'), requestRows = by('request-rows'), header = by('conversation-avatar'), workspace = by('workspace');
  const portrait = by('details-avatar'), title = by('details-title'), about = by('details-about'), members = by('details-members');
  const rail = by('rail-profile'), bridge = window.msgr;
  if (!bridge || !rows || !header || !workspace || !portrait || !title || !about || !members || !rail) return;
  const refPattern = /^[0-9a-f]{32}$/;
  const paintings = new Map();
  let generation = 0, revision = -1, selected = '', rosterRevision = -1, pending = false;
  const el = (tag, cls) => { const node = document.createElement(tag); node.className = cls; return node; };
  const write = (node, text) => { if (node.textContent !== text) node.textContent = text; };
  const initials = (name) => name.trim().split(/\s+/u).slice(0, 2).map((word) => [...word][0] ?? '').join('').toUpperCase();
  function clear(node) {
    const old = paintings.get(node);
    if (!old) return;
    if (old.canvas) { old.canvas.width = 0; old.canvas.height = 0; old.canvas.remove(); }
    paintings.delete(node);
  }
  function paint(node, answer, key) {
    const old = paintings.get(node);
    if (old?.key === key && (!old.canvas || old.canvas.parentNode === node)) return;
    clear(node);
    let canvas = null;
    const { width, height, rgba } = answer;
    if (answer.state === 'ready' && Number.isInteger(width) && Number.isInteger(height) && width > 0 && width <= 160
      && height > 0 && height <= 160 && typeof rgba === 'string' && rgba.length === Math.ceil(width * height * 4 / 3) * 4) {
      try {
        const bytes = Uint8ClampedArray.from(atob(rgba), (byte) => byte.charCodeAt(0));
        if (bytes.length === width * height * 4) {
          const target = el('canvas', 'profile-pixels');
          target.setAttribute('aria-hidden', 'true');
          target.width = width; target.height = height;
          const context = target.getContext('2d');
          if (context) {
            const image = context.createImageData(width, height);
            image.data.set(bytes); context.putImageData(image, 0, 0);
            canvas = target; node.append(canvas);
          }
        }
      } catch { /* a refused pixel buffer leaves initials visible */ }
    }
    paintings.set(node, { key, canvas });
  }
  function clearDetails() {
    clear(portrait);
    portrait.hidden = true; about.hidden = true; write(portrait, ''); write(about, '');
    for (const row of [...members.children]) clear(row.firstElementChild);
    members.hidden = true; members.replaceChildren(); rosterRevision = -1;
  }
  function cancelRefresh() {
    generation++; pending = false;
  }
  function withdrawPixels() {
    cancelRefresh(); revision = -1; rosterRevision = -1;
    for (const node of paintings.keys()) clear(node);
  }
  const candidates = (list) => [...(list?.children ?? [])].flatMap((row) => {
    const node = [...row.children].find((child) => refPattern.test(child.dataset.profileRef ?? ''));
    return node ? [{ node, row, ref: node.dataset.profileRef }] : [];
  });
  const visible = () => !document.hidden && document.body.dataset.view === 'workspace';
  const ask = (ref, index = -1) => bridge.invoke('profiles.view', { ref, index }).catch(() => null);
  async function portraits(jobs, expected, valid) {
    for (let i = 0; i < jobs.length && valid(); i += 8) {
      const batch = jobs.slice(i, i + 8);
      const answers = await Promise.all(batch.map((job) => ask(job.ref, job.index)));
      if (!valid()) return false;
      if (answers.some((answer) => !answer || answer.revision !== expected || answer.state === 'protected')) return false;
      batch.forEach((job, j) => job.render(answers[j]));
    }
    return valid();
  }
  function showDetails(answer, ref, row) {
    if (workspace.dataset.details !== 'open') return;
    const name = answer?.found ? answer.name : row.dataset.title || 'Unknown';
    write(title, name);
    const label = row.dataset.initials || initials(name);
    portrait.className = header.className;
    if (portrait.textContent !== label) { clear(portrait); write(portrait, label); }
    portrait.hidden = false;
    if (answer?.found) {
      paint(portrait, answer, `${ref}:${answer.revision}`);
      write(about, answer.about); about.hidden = !answer.about;
    }
  }
  function memberRow(answer, ref, index) {
    if (!answer.found) return null;
    const row = el('div', 'details-row profile-member'), avatar = el('span', 'avatar avatar-sm'), name = el('span', '');
    avatar.setAttribute('aria-hidden', 'true'); avatar.textContent = initials(answer.name); name.textContent = answer.name;
    row.append(avatar, name);
    return { row, avatar, answer, key: `${ref}:${answer.revision}:${index}` };
  }
  async function refresh() {
    if (!visible()) { withdrawPixels(); return; }
    const chats = candidates(rows), requests = by('requests');
    const items = [...chats, ...(requests && !requests.hidden ? candidates(requestRows) : [])];
    const ref = header.dataset.profileRef || '';
    const current = chats.find((item) => item.ref === ref);
    if (selected !== ref) {
      cancelRefresh(); selected = ref; clear(header); clearDetails(); write(title, current?.row.dataset.title || 'Details');
    }
    const allowed = new Set([...items.map((item) => item.node), header, portrait, rail,
      ...[...members.children].map((row) => row.firstElementChild)]);
    for (const node of paintings.keys()) if (!allowed.has(node)) clear(node);
    if (!current) { clear(header); clearDetails(); write(title, 'Details'); }
    else if (portrait.hidden) showDetails(null, ref, current.row);
    if (pending) return;
    const first = current ?? items[0];
    if (!first) { clear(rail); write(rail, ''); rail.setAttribute('aria-label', 'Your profile'); return; }
    pending = true;
    const started = generation, valid = () => visible() && generation === started
      && (header.dataset.profileRef || '') === ref && (first.row.parentNode === rows || (requests && !requests.hidden && first.row.parentNode === requestRows));
    try {
      const answer = await ask(first.ref);
      if (!valid()) return;
      if (!answer || answer.state === 'protected') { withdrawPixels(); return; }
      revision = answer.revision;
      const show = (node, result, target) => {
        if (result.found) paint(node, result, `${target}:${result.revision}`);
        else clear(node);
      };
      show(first.node, answer, first.ref);
      if (current) {
        const name = answer.found ? answer.name : current.row.dataset.title || 'Unknown';
        write(by('conversation-name'), name);
        header.setAttribute('aria-label', name);
        show(header, answer, ref);
        if (!answer.found) clearDetails();
        else showDetails(answer, ref, current.row);
      }
      const own = chats.find((item) => item.row.dataset.kind === 'noteToSelf');
      if (!own) { clear(rail); write(rail, ''); }
      const jobs = items.filter((item) => item !== first && paintings.get(item.node)?.key !== `${item.ref}:${revision}`)
        .map((item) => ({ ref: item.ref, render: (result) => {
          if (item.row.parentNode === rows || (requests && !requests.hidden && item.row.parentNode === requestRows)) show(item.node, result, item.ref);
        } }));
      const railKey = own && `${own.ref}:${revision}`;
      const paintRail = (result) => {
        const name = result.found ? result.name : '';
        if (rail.textContent !== initials(name)) { clear(rail); write(rail, initials(name)); }
        rail.setAttribute('aria-label', name || 'Your profile'); show(rail, result, own.ref);
      };
      // The rail tile is the account's own profile: Note to Self's index 0, never its "Note to Self" row label.
      if (own && paintings.get(rail)?.key !== railKey) jobs.push({ ref: own.ref, index: 0, render: paintRail });
      const newMembers = [];
      if (current && workspace.dataset.details === 'open' && rosterRevision !== revision) {
        const size = Math.min(1000, answer.members || 0);
        for (let index = 0; index < size; index++) jobs.push({ ref, index, render: (result) => {
          const row = memberRow(result, ref, index);
          if (row) newMembers.push(row);
        } });
      }
      if (!await portraits(jobs, revision, valid)) { if (valid()) withdrawPixels(); return; }
      if (current && workspace.dataset.details === 'open' && rosterRevision !== revision) {
        for (const row of [...members.children]) clear(row.firstElementChild);
        members.replaceChildren(...newMembers.map((item) => item.row));
        for (const item of newMembers) paint(item.avatar, item.answer, item.key);
        members.hidden = newMembers.length === 0; rosterRevision = revision;
      }
    } finally { if (started === generation) pending = false; }
  }
  function accessChanged() {
    withdrawPixels(); void refresh();
  }
  // No main-to-renderer push: while a refresh is still awaiting replies, the poll asks the first row once more over the
  // same profiles.view channel. A protected answer or a moved revision (profile, snapshot, account-state block / accept
  // or protection change) withdraws every portrait and drops the replies still in flight before they can paint.
  async function check() {
    const first = candidates(rows).find((item) => item.ref === (header.dataset.profileRef || '')) ?? candidates(rows)[0];
    if (!first || !visible()) return;
    const started = generation, answer = await ask(first.ref);
    if (pending && started === generation && visible() && (!answer || answer.state === 'protected' || (revision !== -1 && answer.revision !== revision))) accessChanged();
  }
  document.addEventListener('visibilitychange', () => { accessChanged(); if (!document.hidden && !timer) poll(); });
  rows.addEventListener('msgr:chats', () => { void refresh(); });
  new MutationObserver(() => { void refresh(); }).observe(header, { attributes: true, attributeFilter: ['data-profile-ref'] });
  new MutationObserver(accessChanged).observe(document.body, { attributes: true, attributeFilter: ['data-view'] });
  new MutationObserver(() => {
    if (workspace.dataset.details !== 'open') clearDetails();
    cancelRefresh(); void refresh();
  }).observe(workspace, { attributes: true, attributeFilter: ['data-details'] });
  const sync = by('sync');
  if (sync) new MutationObserver(() => { void refresh(); }).observe(sync, { attributes: true, attributeFilter: ['data-revision'] });
  // The poll stops while the page is hidden (visibilitychange restarts it) and backs off from 500 ms to 2 s while the
  // revision stays put; any move returns it to 500 ms.
  let timer = 0, delay = 500;
  function poll() {
    timer = 0;
    if (document.hidden) return;
    const before = revision;
    timer = setTimeout(poll, delay);
    void (pending ? check() : refresh()).then(() => { delay = revision !== -1 && revision === before ? Math.min(delay * 2, 2000) : 500; });
  }
  poll();
})();
