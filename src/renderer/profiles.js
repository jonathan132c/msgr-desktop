'use strict';
// MSGR-15.18-DESKTOP: cached presentation through the reviewed boundary only. Pictures are bounded RGBA on canvases;
// there are no image URLs, identifiers, keys, network, filesystem, HTML strings or crypto in this renderer.
(() => {
  const by = (id) => document.getElementById(id), bridge = window.msgr, rows = by('chat-rows'), details = by('profile-details');
  const rail = by('rail-profile'), members = by('profile-members'), name = by('profile-name'), about = by('profile-about'), avatar = by('profile-avatar');
  if (!bridge || !rows || !details || !rail || !members || !name || !about || !avatar) return;
  const write = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  const initials = (text) => text.split(/\s+/).filter(Boolean).slice(0, 2).map((s) => Array.from(s)[0]).join('').toUpperCase();
  const call = (channel, payload = {}) => bridge.invoke(channel, payload).catch(() => null);
  const opaque = (s) => typeof s === 'string' && /^[0-9a-f]{32}$/.test(s);
  const painted = new Map();
  let generation = 0, running = false, again = false, timer = null, snapshot = null;
  const erase = (node) => {
    const old = painted.get(node);
    if (old) { old.canvas.width = 0; old.canvas.height = 0; old.canvas.remove(); painted.delete(node); }
  };
  const protect = () => { generation++; snapshot = null; for (const node of [...painted.keys()]) erase(node); };
  const paint = async (node, p, rowRef, memberRef, token) => {
    if (!node) return true;
    if (!p) { erase(node); return true; }
    const old = painted.get(node);
    if (old && old.pictureRef === p.pictureRef && old.canvas.parentNode === node) return true;
    erase(node);
    if (!opaque(p.pictureRef)) return true;
    if (document.hidden || token !== generation) return false;
    const result = await call('profiles.picture', { ref: rowRef, memberRef, pictureRef: p.pictureRef });
    const status = result?.state === 'ready' ? await call('profiles.status') : null;
    if (token !== generation || document.hidden || status?.allowed !== true || !result || result.state !== 'ready') return false;
    if (!Number.isInteger(result.width) || result.width < 1 || result.width > 160 || !Number.isInteger(result.height) || result.height < 1 || result.height > 160
      || typeof result.rgba !== 'string' || result.rgba.length > 136536) return false;
    let bytes;
    try { bytes = Uint8ClampedArray.from(atob(result.rgba), (c) => c.charCodeAt(0)); } catch { return false; }
    if (bytes.length !== result.width * result.height * 4) { bytes.fill(0); return false; }
    const canvas = document.createElement('canvas'); canvas.className = 'profile-pixels'; canvas.setAttribute('aria-hidden', 'true');
    canvas.width = result.width; canvas.height = result.height;
    const context = canvas.getContext('2d'); if (!context) { bytes.fill(0); return false; }
    const image = context.createImageData(result.width, result.height); image.data.set(bytes);
    context.putImageData(image, 0, 0); image.data.fill(0); bytes.fill(0);
    if (token !== generation || document.hidden) { canvas.width = 0; canvas.height = 0; return false; }
    node.append(canvas); painted.set(node, { canvas, pictureRef: p.pictureRef });
    return true;
  };
  const run = async () => {
    if (running) { again = true; return; }
    running = true;
    try {
      const status = await call('profiles.status');
      if (!status || !status.allowed || document.hidden) { protect(); return; }
      const token = generation, listRevision = rows.dataset.presentation;
      // The status revision covers native profile, fallback and roster changes. DOM generations cover selection and
      // newly placed columns. An idle poll checks protection/status only: no list scan, details, roster or pixel reads.
      const reuse = snapshot !== null && snapshot.revision === status.revision && snapshot.listRevision === listRevision;
      if (reuse && snapshot.generation === token && snapshot.picturesReady) return;
      write(rail, initials(status.name || '')); rail.setAttribute('aria-label', status.name || 'Your profile'); rail.title = status.about || status.name || '';
      rail.dataset.profileAvatar = 'true'; rail.dataset.profileRef = '';
      const list = Array.from(rows.children), selected = list.find((r) => r.getAttribute('aria-selected') === 'true');
      const rowRef = selected?.dataset.ref || '', byRef = reuse ? snapshot.byRef : new Map();
      byRef.set('', status);
      let complete = true;
      // Read each listed row once per native/list revision; a selection change can reuse those validated responses.
      if (!reuse) for (let at = 0; at < list.length; at += 8) {
        const group = list.slice(at, at + 8);
        await Promise.all(group.map(async (r) => {
          const p = await call('profiles.details', { ref: r.dataset.ref });
          if (!p) complete = false;
          byRef.set(r.dataset.ref, p);
        }));
        if (token !== generation || document.hidden) return;
      }
      const selectedDetails = selected ? byRef.get(rowRef) : null;
      if (token !== generation || document.hidden) return;
      const reuseMembers = reuse && snapshot.rowRef === rowRef;
      let answers = reuseMembers ? snapshot.members : [];
      if (!reuseMembers && selectedDetails?.found) {
        answers = await Promise.all(Array.from({ length: Math.min(1000, selectedDetails.members) }, (_, index) => call('profiles.member', { ref: rowRef, index })));
        if (answers.some((p) => !p)) complete = false;
        if (token !== generation || document.hidden) return;
      }
      if (!reuseMembers) {
        details.hidden = !selectedDetails?.found;
        if (selectedDetails?.found) {
          write(name, selectedDetails.name); write(about, selectedDetails.about); about.hidden = !selectedDetails.about;
          write(avatar, initials(selectedDetails.name)); avatar.dataset.profileAvatar = 'true'; avatar.dataset.profileRef = rowRef;
          // These are presentation rows, never discovery results or selectable account identities.
          const previous = new Map(Array.from(members.children).map((n) => [n.dataset.memberRef, n]));
          const next = answers.filter((p) => p?.found).map((p) => {
            const row = previous.get(p.memberRef) || document.createElement('div'); row.className = 'details-row profile-member'; row.dataset.memberRef = p.memberRef; row.setAttribute('role', 'listitem');
            let picture = row.children[0], label = row.children[1];
            if (!picture) { picture = document.createElement('span'); picture.className = 'avatar'; label = document.createElement('span'); row.append(picture, label); }
            write(picture, initials(p.name)); write(label, p.name); picture.dataset.profileAvatar = 'true'; picture.dataset.profileRef = rowRef;
            picture.dataset.profileMember = p.memberRef; picture.dataset.pictureRef = p.pictureRef;
            return row;
          });
          members.replaceChildren(...next); members.hidden = next.length === 0;
        } else { members.replaceChildren(); members.hidden = true; erase(avatar); }
      }
      if (token !== generation || document.hidden) return;
      for (const node of [...painted.keys()]) if (!node.isConnected) erase(node);
      const surfaces = Array.from(document.querySelectorAll('[data-profile-avatar]'));
      let picturesReady = true;
      for (const node of surfaces) {
        const ref = node.dataset.profileRef || '', member = node.dataset.profileMember || '';
        const p = member ? { pictureRef: node.dataset.pictureRef } : byRef.get(ref);
        if (!await paint(node, p, ref, member, token)) picturesReady = false;
      }
      if (token !== generation || document.hidden) return;
      // A failed capability read retries next poll instead of turning a transient failure into a permanent snapshot.
      snapshot = complete ? { revision: status.revision, listRevision, generation: token, byRef, rowRef, members: answers, picturesReady } : null;
      details.dataset.state = 'ready'; rows.dataset.profiles = String(status.revision);
    } finally {
      running = false;
      if (again) { again = false; void run(); }
      else if (timer === null) timer = setTimeout(() => { timer = null; void run(); }, 1000);
    }
  };
  const changed = () => { generation++; void run(); };
  rows.addEventListener('click', changed);
  new MutationObserver(changed).observe(rows, { childList: true, attributes: true, attributeFilter: ['data-presentation'] });
  const columns = by('columns');
  if (columns) new MutationObserver(changed).observe(columns, { childList: true });
  document.addEventListener('visibilitychange', () => { protect(); if (!document.hidden) void run(); });
  window.addEventListener('pagehide', protect);
  void run();
})();
