'use strict';
// Verified badge (MSGR-30.3-DESKTOP): the ONE shared component for "this contact's safety number is verified". It draws the board's
// DesktopContactInfo.dc.html badge (design/exports/DesktopContactInfo.dc.html lines 46 and 58): a ten-lobe scalloped seal and a
// check mark in a 24 x 24 box, byte for byte the artboard's two paths. Colour, ring, stroke weights, size and offsets are NOT here:
// verified-badge.css is the badge's one theme file (the seal's fill is the accent fade through the gradient defined below, whose stop
// colours the stylesheet gives from the tokens). It holds NO authority (no bridge, network or storage) and writes only DOM it makes:
// create() builds one badge node, mark(avatar, on, label) keeps an avatar showing exactly one badge or none, and it fills the two
// static name hosts of index.html (the conversation header's and the contact profile's title) once at load. The nodes are built with
// DOM APIs only, never an inline style (CSP style-src 'self'), and an SVG element's className is read-only, so the class goes
// through setAttribute. Which rows are verified is decided in the main process (chats.list / chats.contact `verified`); this script
// never asks. Its one global, window.msgrVerifiedBadge, is frozen, non-writable and non-configurable, loaded before chats.js.
(() => {
  const ns = 'http://www.w3.org/2000/svg';
  // The artboard's geometry, verbatim (its svg viewBox is 0 0 24 24).
  const seal = 'M10.49 1.74Q12.00 0.80 13.51 1.74Q15.03 2.68 16.81 2.81Q18.58 2.94 19.26 4.59Q19.93 6.24 21.29 7.39Q22.65 8.54 22.23 10.27Q21.80 12.00 22.23 13.73Q22.65 15.46 21.29 16.61Q19.93 17.76 19.26 19.41Q18.58 21.06 16.81 21.19Q15.03 21.32 13.51 22.26Q12.00 23.20 10.49 22.26Q8.97 21.32 7.19 21.19Q5.42 21.06 4.74 19.41Q4.07 17.76 2.71 16.61Q1.35 15.46 1.77 13.73Q2.20 12.00 1.77 10.27Q1.35 8.54 2.71 7.39Q4.07 6.24 4.74 4.59Q5.42 2.94 7.19 2.81Q8.97 2.68 10.49 1.74Z';
  const check = 'M7.6 12.3l3 3 5.8-6.2';
  const fadeId = 'verified-fade';
  const node = (tag, attributes) => {
    const made = document.createElementNS(ns, tag);
    for (const [name, value] of Object.entries(attributes)) made.setAttribute(name, value);
    return made;
  };
  const isBadge = (child) => typeof child.getAttribute === 'function' && child.getAttribute('data-verified-badge') !== null;
  /** One badge: an aria-hidden svg (its name lives on the avatar or host that carries it), the seal then the check. */
  const create = () => {
    const badge = node('svg', { class: 'verified-badge', 'data-verified-badge': '', viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    badge.append(node('path', { class: 'verified-seal', d: seal }), node('path', { class: 'verified-check', d: check }));
    return badge;
  };
  const set = (target, name, value) => { if (target.getAttribute(name) !== value) target.setAttribute(name, value); };
  const drop = (target, name) => { if (target.getAttribute(name) !== null) target.removeAttribute(name); };
  /**
   * Makes `avatar` show exactly one badge (on) or none (off), idempotently: safe after chats.js rewrote the avatar's text (which
   * removes children), and it never stacks a second badge. When on, the avatar is an image named "<label>, verified"; when off it
   * is decorative (aria-hidden, no role or name), as the row's initials square always was.
   */
  const mark = (avatar, on, label) => {
    const have = Array.from(avatar.children).filter(isBadge);
    if (on === true) {
      if (have.length === 0) avatar.append(create()); else for (const extra of have.slice(1)) extra.remove();
      set(avatar, 'role', 'img'); set(avatar, 'aria-label', `${label}, verified`); drop(avatar, 'aria-hidden');
    } else {
      for (const old of have) old.remove();
      set(avatar, 'aria-hidden', 'true'); drop(avatar, 'role'); drop(avatar, 'aria-label');
    }
    const flag = String(on === true);
    if (avatar.dataset.verified !== flag) avatar.dataset.verified = flag;
  };
  // The seal's fill gradient, defined once per document (the artboard's vfade): 135 degrees as x1 0 y1 0 x2 1 y2 1; the two stop
  // colours are the stylesheet's (.verified-fade-from / .verified-fade-to).
  if (document.getElementById(fadeId) === null) {
    const defs = node('svg', { class: 'verified-defs', 'aria-hidden': 'true' }), gradient = node('linearGradient', { id: fadeId, x1: '0', y1: '0', x2: '1', y2: '1' });
    gradient.append(node('stop', { class: 'verified-fade-from', offset: '0' }), node('stop', { class: 'verified-fade-to', offset: '1' }));
    const wrapper = node('defs', {});
    wrapper.append(gradient); defs.append(wrapper); document.body.append(defs);
  }
  // The two static name hosts (the conversation header's and the contact profile's title) keep their own role, name and `hidden`.
  for (const id of ['conversation-verified', 'contact-profile-verified']) {
    const host = document.getElementById(id);
    if (host !== null && !Array.from(host.children).some(isBadge)) host.append(create());
  }
  Object.defineProperty(window, 'msgrVerifiedBadge', { value: Object.freeze({ create, mark }), writable: false, enumerable: false, configurable: false });
})();
