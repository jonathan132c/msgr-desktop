'use strict';

// Only protected, already-decoded pixels cross this boundary. Dropping a portrait also releases its canvas backing store.
(() => {
  const by = (id) => document.getElementById(id);
  const rows = by('chat-rows'), requestRows = by('request-rows'), header = by('conversation-avatar'), workspace = by('workspace');
  // MSGR-11.204-DESKTOP nit 8: #details-title is ui.js's alone (the design's "Group details" / "Details"); the chat or
  // profile name is written here, into #details-name under it.
  const portrait = by('details-avatar'), detailsName = by('details-name'), about = by('details-about'), members = by('details-members');
  const roster = by('details-members-section');
  const rail = by('rail-profile'), bridge = window.msgr;
  if (!bridge || !rows || !header || !workspace || !portrait || !detailsName || !about || !members || !roster || !rail) return;
  const refPattern = /^[0-9a-f]{32}$/;
  const paintings = new Map();
  let generation = 0, revision = -1, selected = '', rosterRevision = -1, pending = false;
  const el = (tag, cls) => { const node = document.createElement(tag); node.className = cls; return node; };
  const write = (node, text) => { if (node.textContent !== text) node.textContent = text; };
  // MSGR-33.8-DESKTOP: the screenshot dot (shots-dot.js) from profiles.view's `allowsShots`, re-applied after anything that rewrote the
  // avatar's text. Chat-row avatars are chats.js's (its chats.list answer); this script marks the header, details portrait, members,
  // the rail tile and the message-request rows. `rest` is how the avatar looks with no dot ('img' named, or 'hidden' decorative).
  const dot = (node, answer, label, rest) => window.msgrShotsDot?.mark(node, answer?.found === true && answer.allowsShots === true, label, rest);
  const showName = (text) => { write(detailsName, text); detailsName.hidden = !text; };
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
    portrait.hidden = true; about.hidden = true; write(portrait, ''); write(about, ''); dot(portrait, null, '', 'hidden');
    for (const row of [...members.children]) clear(row.firstElementChild);
    roster.hidden = true; members.replaceChildren(); members.removeAttribute('aria-busy'); rosterRevision = -1;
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
  // true once every job rendered; 'protected' for a protected or failed answer (the caller withdraws every portrait);
  // 'stale' when the pass was superseded or the revision moved (MSGR-11.204-DESKTOP nit 3: what is painted stays until the
  // next pass repaints it, never withdrawn first).
  async function portraits(jobs, expected, valid) {
    for (let i = 0; i < jobs.length && valid(); i += 8) {
      const batch = jobs.slice(i, i + 8);
      const answers = await Promise.all(batch.map((job) => ask(job.ref, job.index)));
      if (!valid()) return 'stale';
      if (answers.some((answer) => !answer || answer.state === 'protected')) return 'protected';
      if (answers.some((answer) => answer.revision !== expected)) return 'stale';
      batch.forEach((job, j) => job.render(answers[j]));
    }
    return valid() || 'stale';
  }
  function showDetails(answer, ref, row) {
    if (workspace.dataset.details !== 'open') return;
    const name = answer?.found ? answer.name : row.dataset.title || 'Unknown';
    showName(name);
    const label = row.dataset.initials || initials(name);
    portrait.className = header.className;
    if (portrait.textContent !== label) { clear(portrait); write(portrait, label); }
    portrait.hidden = false;
    if (answer?.found) {
      paint(portrait, answer, `${ref}:${answer.revision}`);
      write(about, answer.about); about.hidden = !answer.about;
    }
    dot(portrait, answer, name, 'hidden');
  }
  function memberRow(answer, ref, index) {
    if (!answer.found) return null;
    const row = el('div', 'details-row profile-member'), avatar = el('span', 'avatar avatar-sm'), name = el('span', '');
    avatar.setAttribute('aria-hidden', 'true'); avatar.textContent = initials(answer.name); name.textContent = answer.name;
    dot(avatar, answer, answer.name, 'hidden');
    if (avatar.dataset.shots === 'true') name.setAttribute('aria-hidden', 'true'); // the dotted avatar already names the member once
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
      cancelRefresh(); selected = ref; clear(header); clearDetails(); showName(current?.row.dataset.title || '');
      dot(header, null, current?.row.dataset.title || 'Unknown', 'img'); // the previous chat's dot never outlives the switch
    }
    const allowed = new Set([...items.map((item) => item.node), header, portrait, rail,
      ...[...members.children].map((row) => row.firstElementChild)]);
    for (const node of paintings.keys()) if (!allowed.has(node)) clear(node);
    if (!current) { clear(header); clearDetails(); showName(''); }
    else if (portrait.hidden) showDetails(null, ref, current.row);
    if (pending) return;
    const first = current ?? items[0];
    if (!first) { clear(rail); write(rail, ''); rail.setAttribute('aria-label', 'Your profile'); dot(rail, null, 'Your profile', 'img'); return; }
    pending = true;
    const started = generation, valid = () => visible() && generation === started
      && (header.dataset.profileRef || '') === ref && (first.row.parentNode === rows || (requests && !requests.hidden && first.row.parentNode === requestRows));
    try {
      const answer = await ask(first.ref);
      if (!valid()) return;
      if (!answer || answer.state === 'protected') { withdrawPixels(); return; }
      revision = answer.revision;
      const show = (node, result, target, rest) => {
        if (result.found) paint(node, result, `${target}:${result.revision}`);
        else clear(node);
        if (rest) dot(node, result, result.name, rest);
      };
      const restOf = (item) => (requests && item.row.parentNode === requestRows ? 'hidden' : undefined);
      show(first.node, answer, first.ref, restOf(first));
      if (current) {
        const name = answer.found ? answer.name : current.row.dataset.title || 'Unknown';
        write(by('conversation-name'), name);
        header.setAttribute('aria-label', name);
        show(header, answer, ref);
        dot(header, answer, name, 'img');
        if (!answer.found) clearDetails();
        else showDetails(answer, ref, current.row);
      }
      const own = chats.find((item) => item.row.dataset.kind === 'noteToSelf');
      // MSGR-11.204-DESKTOP nit 11: without a listed Note to Self row the tile stays blank (index.html names the gap).
      if (!own) { clear(rail); write(rail, ''); dot(rail, null, 'Your profile', 'img'); }
      const jobs = items.filter((item) => item !== first && paintings.get(item.node)?.key !== `${item.ref}:${revision}`)
        .map((item) => ({ ref: item.ref, render: (result) => {
          if (item.row.parentNode === rows || (requests && !requests.hidden && item.row.parentNode === requestRows)) show(item.node, result, item.ref, restOf(item));
        } }));
      const railKey = own && `${own.ref}:${revision}`;
      const paintRail = (result) => {
        const name = result.found ? result.name : '';
        if (rail.textContent !== initials(name)) { clear(rail); write(rail, initials(name)); }
        rail.setAttribute('aria-label', name || 'Your profile'); show(rail, result, own.ref);
        dot(rail, result, name || 'Your profile', 'img');
      };
      // The rail tile is the account's own profile: Note to Self's index 0, never its "Note to Self" row label.
      if (own && paintings.get(rail)?.key !== railKey) jobs.push({ ref: own.ref, index: 0, render: paintRail });
      const newMembers = [], rebuild = Boolean(current) && workspace.dataset.details === 'open' && rosterRevision !== revision;
      if (rebuild) {
        const size = Math.min(1000, answer.members || 0);
        // MSGR-11.204-DESKTOP nit 10: a roster not shown yet fills in batch by batch as its answers arrive, marked aria-busy
        // until the last one; a roster already shown is swapped whole at the end, so a refresh never blanks it.
        const progressive = size > 0 && members.children.length === 0;
        if (size > 0) { members.setAttribute('aria-busy', 'true'); roster.hidden = false; }
        for (let index = 0; index < size; index++) jobs.push({ ref, index, render: (result) => {
          const row = memberRow(result, ref, index);
          if (!row) return;
          newMembers.push(row);
          if (progressive) { members.append(row.row); paint(row.avatar, row.answer, row.key); }
        } });
      }
      const outcome = await portraits(jobs, revision, valid);
      if (outcome !== true) { if (outcome === 'protected' && valid()) withdrawPixels(); return; }
      if (rebuild) {
        const kept = new Set(newMembers.map((item) => item.row));
        for (const row of [...members.children]) if (!kept.has(row)) clear(row.firstElementChild);
        members.replaceChildren(...newMembers.map((item) => item.row));
        for (const item of newMembers) paint(item.avatar, item.answer, item.key);
        members.removeAttribute('aria-busy'); roster.hidden = newMembers.length === 0; rosterRevision = revision;
      }
    } finally { if (started === generation) pending = false; }
  }
  function accessChanged() {
    withdrawPixels(); void refresh();
  }
  // No main-to-renderer push: while a refresh is still awaiting replies, the poll asks the first row once more over the
  // same profiles.view channel. A protected (or failed) answer withdraws every portrait and drops the replies still in
  // flight before they can paint. MSGR-11.204-DESKTOP nit 3: a moved revision (profile, snapshot, account-state block /
  // accept) drops those replies and re-asks at once, but keeps what is painted until each fresh answer repaints or clears
  // it, so a launch sweep changing contacts one at a time no longer tears every portrait down; profiles.view still
  // re-authorizes every portrait it repaints.
  // MSGR-11.204-DESKTOP: declined — a per-ref revision (re-asking only the rows whose profile changed) needs a field
  // profiles.view does not carry: its one revision is global (profile-boundary.ts), and widening a capability is outside
  // this nit ticket, so every row is still re-asked once per move.
  async function check() {
    const first = candidates(rows).find((item) => item.ref === (header.dataset.profileRef || '')) ?? candidates(rows)[0];
    if (!first || !visible()) return;
    const started = generation, answer = await ask(first.ref);
    if (!pending || started !== generation || !visible()) return;
    if (!answer || answer.state === 'protected') accessChanged();
    else if (revision !== -1 && answer.revision !== revision) { cancelRefresh(); void refresh(); }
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
