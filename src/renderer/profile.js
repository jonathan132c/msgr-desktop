'use strict';
// Profile pictures, about and group members (MSGR-15.18-DESKTOP). A classic deferred script wrapped so it adds no global. Its
// only authority is the frozen window.msgr.invoke bridge over profiles.view {ref, index}: a listed chat's (or a group member's)
// display name, about and profile-picture RGBA, by the chat list's opaque row ref and a roster index (no aci, key or URL ever
// crosses). Pictures are raw RGBA painted with putImageData into a canvas.avatar-picture inside the existing avatar square
// (never an image URL: the CSP keeps default-src 'none' with no img-src); without a picture the initials stay. It paints:
//   - every chat row's avatar (#chat-rows), the open chat's header avatar (#conversation-avatar), the details avatar
//     (#details-avatar) and about (#details-about), a group's members (#details-members: avatar + name per active member), and
//     the rail's own profile square (#rail-profile: this account's initials and picture, from the Note to Self row);
//   - again whenever the chat list's revision moves (#chat-rows data-revision: chats.status folds the profile revision in, so a
//     changed name, about or picture shows without a restart) and on every selection change.
// Media protection (media-protection.ts in the main process decides): a `protected` answer clears every painted canvas; a hidden
// page invalidates pending answers and clears pictures at once; a visible page asks again. A 1 s tick asks one ref and clears
// all on `protected`, then refreshes after unlock. Painted RGBA is zeroed after painting. Text is textContent only.
// Signals: #details-members data-state once per details paint ("group" | "person" | "none"), and #chat-rows data-pictures
// (how many row pictures are painted) once per pass.
(() => {
  const by = (id) => document.getElementById(id);
  const rows = by('chat-rows'), head = by('conversation-avatar'), detailsAvatar = by('details-avatar'), about = by('details-about');
  const members = by('details-members'), memberRows = by('details-members-rows'), rail = by('rail-profile'), heading = by('details-title');
  const bridge = window.msgr;
  if (!bridge || !rows || !head) return;
  const str = (v) => (typeof v === 'string' ? v : '');
  const el = (tag, cls) => { const n = document.createElement(tag); n.className = cls; return n; };
  const initials = (title) => {
    const words = title.split(/\s+/).filter((w) => w !== ''), first = (w) => (w === undefined ? '' : Array.from(w)[0].toUpperCase());
    return words.length > 1 ? first(words[0]) + first(words[words.length - 1]) : first(words[0]);
  };
  const view = (ref, index = -1) => bridge.invoke('profiles.view', { ref, index }).catch(() => null);
  const painted = new Set();
  /** Clears `avatar`'s picture (the initials show again). */
  const clear = (avatar) => {
    const canvas = avatar ? Array.from(avatar.children).find((c) => c.className === 'avatar-picture') : null;
    if (canvas) { canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height); canvas.remove(); }
    if (avatar) { delete avatar.dataset.picture; painted.delete(avatar); }
  };
  const clearAll = () => { for (const a of [...painted]) clear(a); };
  /** Paints one answer's picture into `avatar` (or clears it); false when the answer says `protected`. */
  const paint = (avatar, v) => {
    if (!avatar) return true;
    if (document.hidden || !v || v.state === 'protected') { protect(); return false; }
    const w = v.width, h = v.height;
    if (v.state !== 'ready' || !Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0 || w > 160 || h > 160) { clear(avatar); return true; }
    let bytes;
    try { const raw = atob(str(v.rgba)); bytes = new Uint8ClampedArray(raw.length); for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i); } catch { clear(avatar); return true; }
    if (bytes.length !== w * h * 4) { bytes.fill(0); clear(avatar); return true; }
    let canvas = Array.from(avatar.children).find((c) => c.className === 'avatar-picture');
    if (!canvas) { canvas = el('canvas', 'avatar-picture'); canvas.setAttribute('aria-hidden', 'true'); avatar.appendChild(canvas); }
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d'), img = ctx.createImageData(w, h);
    img.data.set(bytes); ctx.putImageData(img, 0, 0); bytes.fill(0); img.data.fill(0);
    avatar.dataset.picture = 'ready'; painted.add(avatar);
    return true;
  };
  const avatarOf = (row) => Array.from(row.children).find((c) => /(^| )avatar( |$)/.test(c.className)) ?? null;
  const selected = () => Array.from(rows.children).find((r) => r.getAttribute('aria-selected') === 'true') ?? null;
  const write = (node, value) => { if (node && node.textContent !== value) node.textContent = value; };

  let pass = 0, detailPass = 0, guarded = false;
  const protect = () => { guarded = true; pass++; detailPass++; clearAll(); rows.dataset.pictures = '0'; };
  const clearMembers = () => {
    if (!memberRows) return;
    for (const a of [...painted]) if (memberRows.contains(a)) clear(a);
    memberRows.replaceChildren();
  };
  const refresh = async () => {
    if (document.hidden) { protect(); return; }
    const mine = ++pass, list = Array.from(rows.children).filter((r) => r.dataset.ref);
    const answers = await Promise.all(list.map((r) => view(r.dataset.ref)));
    if (mine !== pass || document.hidden) return;
    for (const a of [...painted]) if (![head, detailsAvatar, rail].includes(a) && !rows.contains(a) && !memberRows?.contains(a)) clear(a);
    if (answers.some((v) => !v || v.state === 'protected')) { protect(); return; }
    guarded = false;
    let shown = 0;
    for (let i = 0; i < list.length; i++) { if (!paint(avatarOf(list[i]), answers[i])) return; if (answers[i]?.state === 'ready') shown++; }
    rows.dataset.pictures = String(shown);
    // This account's own square: the Note to Self row is this account's own profile.
    const own = list.findIndex((r) => r.dataset.kind === 'noteToSelf');
    if (rail && own >= 0 && answers[own]?.found === true) {
      const name = str(answers[own].name);
      if (rail.dataset.picture !== 'ready') write(rail, initials(name));
      rail.setAttribute('aria-label', name === '' ? 'Your profile' : `Your profile, ${name}`);
      if (!paint(rail, answers[own])) return;
      if (answers[own].state !== 'ready') write(rail, initials(name));
    } else if (rail) { clear(rail); write(rail, ''); rail.setAttribute('aria-label', 'Your profile'); }
    await details();
  };
  /** The open chat: the header and details avatar, the about line and (a group) its members. */
  const details = async () => {
    const row = selected(), mine = pass, detail = ++detailPass;
    clear(head); clear(detailsAvatar); clearMembers(); write(about, '');
    if (!row || document.hidden) {
      if (detailsAvatar) detailsAvatar.hidden = true;
      if (!row) write(heading, 'Details');
      if (members) { members.hidden = true; members.dataset.state = 'none'; }
      return;
    }
    const current = () => mine === pass && detail === detailPass && selected() === row && !document.hidden;
    const v = await view(row.dataset.ref);
    if (!current()) return;
    if (!paint(head, v) || !paint(detailsAvatar, v)) return;
    if (heading) write(heading, row.dataset.kind === 'group' ? 'Group details' : str(v?.name) || 'Unknown');
    if (detailsAvatar) { detailsAvatar.hidden = !v || v.found !== true || row.dataset.kind === 'group'; if (v?.state !== 'ready') write(detailsAvatar, row.dataset.initials || ''); }
    if (about) { const text = row.dataset.kind === 'group' ? '' : str(v?.about); write(about, text); about.hidden = text === ''; }
    if (!members || !memberRows) return;
    const n = v && row.dataset.kind === 'group' ? Math.max(0, Math.min(1000, Math.round(Number(v.members) || 0))) : 0;
    if (n === 0) { members.hidden = true; members.dataset.state = row.dataset.kind === 'group' ? 'group' : 'person'; return; }
    const people = await Promise.all(Array.from({ length: n }, (_, index) => view(row.dataset.ref, index)));
    if (!current()) return;
    if (people.some((p) => !p || p.state === 'protected')) { protect(); return; }
    const made = people.filter((p) => p && p.found === true).map((p) => {
      const item = el('div', 'details-row member-row'), avatar = el('span', 'avatar avatar-sm'), name = el('span', 'member-name');
      const label = str(p.name) || 'Unknown';
      avatar.setAttribute('aria-hidden', 'true'); avatar.textContent = initials(label); name.textContent = label;
      item.append(avatar, name);
      return { item, avatar, p };
    });
    memberRows.replaceChildren(...made.map((m) => m.item));
    for (const m of made) if (!paint(m.avatar, m.p)) return;
    members.hidden = made.length === 0; members.dataset.state = 'group';
  };
  // Re-paint when the list's revision moves (a profile change folds into it) and on every selection change.
  new MutationObserver(() => { void refresh(); }).observe(rows, { attributes: true, attributeFilter: ['data-revision'] });
  rows.addEventListener('click', () => { void Promise.resolve().then(details); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) protect(); else void refresh(); });
  // One ask a second withdraws pixels on a screen lock and repaints after unlock, even though no picture is then showing.
  const tick = () => setTimeout(async () => {
    const row = document.hidden ? null : Array.from(rows.children).find((r) => r.dataset.ref);
    if (row) { const v = await view(row.dataset.ref); if (!v || v.state === 'protected' || v.found !== true) protect(); else if (guarded) await refresh(); }
    tick();
  }, 1000);
  tick();
  void refresh();
})();
