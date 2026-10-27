# MSGR-16.15-DESKTOP recovery

The block was a real requirement violation: plaintext consent and crash records. Added OS-wrapped key initialization with native authenticated encryption for both stores, no unavailable/weak-Linux fallback, and restart/tamper tests. Re-run real Electron probe and npm run check before ship. This requirement is not an AC waiver.

Original blocker:

ac-failed: task-1: The task requires the behavior to run through encrypted state, and the ticket's security invariants require encrypted local storage. The consent preference and the local crash store are not encrypted, and listing this as a gap does not meet the requirement. It needs an encrypted store or an explicit waiver from the board or operator. The UI and wire-contract parts are met in source. (src/main/diagnostics-store.ts:45-55 and 19-26 write diagnostics-consent.json and crash-reports/crashes.jsonl as plaintext JSON in userData. contracts/msgr-16-15-desktop.yaml lists this as a gap ('The consent flag is a plaintext boolean preference in userData ... encrypted local storage lands with its own MSGR ticket'). The production UI (src/renderer/diagnostics.js, src/renderer/index.html) and the shared wire contract (src/main/security.ts:42; the contract's exposes block) are in place.)
