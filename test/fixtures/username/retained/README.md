# MSGR-16.4-DESKTOP retained evidence

What `npm run check` proves (controlled fixtures, production path; `test/username*.test.mjs`, `test/unlink.test.mjs`):

- AC1 change: reserve / confirm through the production clients against the relay fake (`../relay.mjs`, msgr-server MSGR-2.1
  semantics), ONE usernameSync applied locally first, the phone harness decrypting exactly one, replay / older / newer /
  offline / relaunch convergence, a later snapshot never resurrecting the old name; the phone's 409 / 422 / invalid / offline
  mapping and copy; 410 expiry (one re-reserve) and the user's edit dropping the reservation, as SEPARATE tests.
- AC2 link: the shown link, Copy and the QR (decoded by the independent reader `../../safety/qr-read.mjs`) are the one stored
  record, reused across a relaunch; R1 reset makes the prior link resolve 404 at the relay fake (MSGR-2.4 replace semantics);
  a username change re-mints; R2 the clipboard string and every answer carry no device credential (scanner red on a planted
  canary first).
- Launch / layout / bench evidence re-run on this host for the changed launch sources: `test/probe/reports/darwin-arm64.json`,
  `test/layout/reports/`, `test/fixtures/transcript/retained/` (digest-gated by their suites).

Pre-fix red: structural. The base tree has no username.* channel, no `dist/main/username.js` and no usernameSync kind, so every
suite above fails at module load (import of a missing module) on the base; no separate red log was captured for this ticket.

Deferred observations, NOT passed (incomplete until an operator records them):

- a live msgr-server round trip for change, link mint and reset (only the transcribed route semantics are exercised);
- the real OS clipboard (Electron `clipboard`) receiving and clearing the link;
- a live phone applying usernameSync or resolving the opaque link (the phone of record still shares the plain link and the
  published account-state inventory has no username kind);
- the Settings > Username section driven in the production Electron window, and the operator-attended release checks.
