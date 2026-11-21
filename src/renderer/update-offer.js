'use strict';
// The verified-offer rules both update surfaces share (MSGR-11.67-DESKTOP): update.js (MSGR-16.17-DESKTOP, the update
// region) and delivery.js (MSGR-16.13-DESKTOP, the incompatible-delivery prompt) read the same update.status answer and
// differ only in their state copy. It holds NO authority (no bridge, DOM, network or storage): the failure reasons, the
// status line (a surface's own state copy plus the reason), whether the answer is a verified offer (ready / installing
// with a version: only then are a version and release notes shown) and whether Install is offered (ready only). Its one
// global, window.msgrUpdateOffer, is frozen, non-writable and non-configurable; it is loaded before both scripts.
(() => {
  const reasons = Object.freeze({ download: 'The download failed.', verification: 'The update failed signature verification.',
    rollback: 'The offered version is older than the installed version.', install: 'The installer could not be opened.' });
  const own = (table, key) => (Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined);
  const offered = (u) => u !== null && typeof u === 'object' && (u.state === 'ready' || u.state === 'installing')
    && typeof u.offeredVersion === 'string' && u.offeredVersion !== '';
  const view = Object.freeze({
    reasons,
    /** `copy` is the surface's state copy; an unknown state reads as its `unavailable` entry. */
    line: (copy, u) => [own(copy, u.state) ?? copy.unavailable, own(reasons, u.reason) ?? ''].filter(Boolean).join(' '),
    offered,
    version: (u) => (offered(u) ? `Version ${u.offeredVersion}` : ''),
    notes: (u) => (offered(u) && typeof u.notes === 'string' ? u.notes : ''),
    installable: (u) => u !== null && typeof u === 'object' && u.state === 'ready',
  });
  Object.defineProperty(window, 'msgrUpdateOffer', { value: view, writable: false, enumerable: false, configurable: false });
})();
