# MSGR-16.1-DESKTOP retained evidence

Out of scope (AC1, number settings): two-way sync of "who can see my number" and "who can find me by number" with the
phone apps is tracked in MSGR-483 (Android) and MSGR-484 (iOS); until then phones ignore the desktop-PROPOSED
`numberPrivacySync`, which converges this account's linked computers. The fixture phone uses desktop reducers and
establishes no phone compatibility.

- `prefix-red.json`: `node test/fixtures/privacy/prefix-red.mjs` against the BASE (the worktree's HEAD sources for R1-R3, the
  base handler table without the privacy boundary for R4). Every case is RED:
  - R1 no privacy.status / privacy.set in the registry or the preload;
  - R2 no numberPrivacySync in the codec;
  - R3 no Settings > Privacy section script tag or privacy.js;
  - R4 read receipts on from the phone, turned off here (refused on the base), then the chat read: a read receipt leaves.
- `fixed.json`: the same script with `--fixed` on the changed tree; every case green.
- `contract.json`: `npm run contract:privacy-receipts` (after a fresh build), binding the exact proposal, the independent
  `../number-vector.json` bytes and the compiled codec. Local wire evidence only; the lane's contract publication and
  cross-repo / live phone compatibility remain separate, pending observations.

All three were regenerated on 2026-11-19 (macOS arm64, Node 26.13.0) after a fresh `npm run build`.

The enforcement, convergence and screen cases themselves run in `npm run check` (test/privacy*.test.mjs, tests named MSGR-16.1):
corrupt account-state values, failed local ordering writes, double-write failures (ordering record AND retry record) for local
and inbound read-receipt / typing changes, stale snapshots, same-tick toggle/read ordering, timer/switch concurrent writers,
both families' duplicate/offline/restart cases, disabled 409/410 typing corrections, native-button keyboard default actions in
the DOM fixture and visibility refresh. The double-write-failure cases first ran RED on this tree (4 cases: `privacy.status`
answered the old permissive state, synced true) because the memory-held retry was keyed by the account-sync store VIEW while
the gates read the underlying store; account-sync.ts now keys held privacy by `storeIdentity`, and they pass. The chooser
regressions model the shipped CSS display cascade; that bounded model is not native browser proof.

## MSGR-11.180-DESKTOP (review nits of MSGR-16.1-DESKTOP)

- `msgr-11-180-prefix-red.log`: `node test/fixtures/privacy/prefix-red-msgr-11-180.mjs <base>` (base 723f471, macOS arm64,
  Node 26.13.0): the base tree overlaid with ONLY test/privacy-ui.test.mjs and its privacy / chats fixtures. The eight MSGR-16.1
  screen tests pass there; MSGR-11.180 N2, N3a, N3b, N4 and N5 are RED (polled outside Settings, no visible note, a repeated
  failure not said again, the duplicated .privacy-switch, no card spacing). Nit 1 (a reasoned decline in account-sync.ts) and
  nit 6 (a comment) owe no red. N5 is a shipped-CSS rule-level pin; no measured layout of the Privacy section is claimed.

## Deferred observations: NOT passed

These need hosts, devices or a phone build this lane does not have; they stay pending and must not be reported as passed:

- live phone convergence of the published privacySync written here, and of numberPrivacySync AFTER its phone
  implementation exists (today the phone ignores this desktop proposal);
- a real OS screen reader (VoiceOver / Narrator / Orca) reading the switches, the number rows and #privacy-live;
- OS / device / signing proofs and the MSGR operator's attended release checks.
