# Receipt collector regression proofs

MSGR-11.121-DESKTOP addresses the duplication nit: the ten direct collectors import
`scripts/contract-receipt-helpers.mjs`, the sole owner of `storeRecords()`, `isolate()`
and `run()`. Reaction and pin reach the same owner through quote's consumer collector.
Scenarios, receipt formats, publication guards and `mutateEntry()` stay in their collectors.
Isolation retains null candidate deletion; base and link still pass only text candidates.

The local regressions need Node only and run the actual collector CLIs in private staged
checkouts. They trace the shared function bodies, exercise usage and published-record
guards (including refusal to relabel a registered consumer as an expectation fixture),
and simulate a resolver subprocess failure after isolation. The helper tests
cover exact-text hashes, sorted records, full-tree copies, ordered overlays, source
immutability, literal synchronous arguments and spawn result handling. They pin the
120000 ms timeout option; they do not observe an actual timer expiry.

Controller command for these targeted regressions:

```sh
node --test test/contract-receipt-helpers.test.mjs test/contract-receipt-entrypoints.test.mjs test/lint-coverage.test.mjs
```

For a real-engine comparison, the controller can run:

```sh
node test/fixtures/contracts/receipt-collector-proof.mjs --kit <gantry-checkout> --instance <MSGR-board> --baseline fd5e81ebd7ea59e7943cf1b9abfffaf7a0ae1544
```

The optional comparison requires Python and the lane engine's dependencies. It loads
baseline collector sources from Git and stages baseline and current CLIs with identical
current proposals, fixtures and private instance snapshots. Each snapshot retains only
the selected published upstreams and, where allowed, the ticket's superseded consumer;
it copies configs, normalized data and every schema. The report records every retained
and excluded record. Baseline and candidate receive independent copies of the same
selected snapshot; each invocation's before/after manifest is recorded and compared,
including on failure. A local regression exercises a failed child that mutates its
copy and verifies that the next child still receives the original bytes.
Each completed invocation is retained immediately, so a later harness error does not
discard the earlier invocation's evidence.
Published-record refusals are covered separately by local tests.
The live board and canonical retained receipt JSON files are never written.

JSON stdout contains both receipt sets, CLI results, helper traces, snapshot selections
and before/after source manifests. Receipt equality is exact, including hashes, coverage,
scenario order, expected exits, no-op non-evidence labels and isolated publication
read-back. Matching unexpected failures produce `complete: false` and exit 1. Missing
prerequisites also produce incomplete evidence. All scratch files, including subprocess
temporary stores, live under the worktree outside source scans and are cleaned in
`finally`; their `.receipt-collector-*` prefix is gitignored, so copies an interrupted
run leaves behind are never committed. Python bytecode writes are disabled. Run this through the lane's lifecycle
wrapper when required by the workflow.

Before running the existing affected contract regressions, the controller must build
fresh output because those tests import `dist/main`:

```sh
npm run build
node --test test/update-contract.test.mjs test/link-contract.test.mjs test/prekey-contract.test.mjs test/delivery-contract.test.mjs test/sync-contract.test.mjs test/update-incompat-contract.test.mjs test/account-sync-contract.test.mjs test/attachment-contract.test.mjs test/history-contract.test.mjs test/message-quote-contract.test.mjs test/message-reaction-contract.test.mjs test/message-pin-contract.test.mjs
```

The controller owns execution and the full `npm run check` gate. A procedure or fixture
alone is not passing evidence. No tests, builds or real-engine comparisons were run in
this implementation step; the pre-extraction ownership red proof is also unrecorded.
Deferred OS/device/service observations remain pending. These proofs do not establish
product transport versus decrypt failures, real timeout expiry, measured layout height,
phone interoperability or signing behavior.
