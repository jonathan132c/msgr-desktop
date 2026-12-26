# Release readiness and the certification gate (MSGR-16.14-DESKTOP)

Durable record of what the release gate decides, what it can never decide, and the decisions it is waiting for. Everything here is a requirement or a refusal;
nothing is a claim that an attended check ran. The attended runs themselves are in `docs/manual-tests.md` (MSGR-16.14-DESKTOP, PENDING, owner: the MSGR operator).

## What the gate is

- `src/main/release-readiness.ts`: the readiness manifest (`msgr-release-readiness/1`). One row per obligation, every row `incomplete`, each with the MSGR operator as
  owner, the exact produce and verify commands, the host requirement and the credential identifier NAMES. `parseReadiness()` refuses any row that says otherwise.
- `src/main/release-evidence.ts`: `msgr-release-evidence/1` (the producer's signed record for one installer target) and `msgr-release-policy/1` (the trusted issuers,
  configured independently of the evidence). Evidence is accepted only when an Ed25519 signature verifies under the key the POLICY names for its issuer id.
  Evidence that carries a trust root, a key, an issuer list or an `approved` / `passed` / `certified` flag is refused as `self-authorizing` before any key is consulted.
- `src/main/release-gate.ts`: the decision. It judges the evidence against facts re-derived from the bytes and the tree (artifact digest and size, commit, version, build
  digest, release configuration, signing identifier shapes, the libsignal prebuild, the OS verification tools) and then asks for the two things evidence can never
  grant: a certification record per protection row (`certifiedRecords()`, empty) and the engineering approvals (`thresholdApprovals()`, empty).
- `scripts/release-check.mjs` (`npm run release:check`): the command. `--target` judges one artifact on its native host; `--aggregate` judges the whole release.
  Only its production ports reach `production` mode; there is no flag or variable that injects records, approvals, ports or a mode.
- `.github/workflows/release.yml`: package (native runner per target) then release-check (same target) then release-gate then publish; publish needs both gates and
  re-checks the exact files it uploads. No `if:`, `continue-on-error`, `|| true` or multi-line `run` exists in it.

## Decisions that remain with a human

1. **The memory budget.** The specification states the budget three ways and gives no unit:
   - line 320: "Targets are proposals to confirm with engineering; none has been measured yet."
   - line 334: "Under 400 MB with 3 windows open and media loaded."
   - line 370: "so the 400 MB budget above stays a hard limit."
   - the unit: "The spec does not say whether "MB" is 10^6 or 2^20 bytes: the harness judges strictly below 400,000,000 bytes and records the MiB figure too."

   The gate keeps `conflict-unresolved` until an approval record for the `memory` target names BOTH a unit (MB | MiB) and a classification (hard-limit | proposal).
   An agent may not make this decision; the approval record shape is `{ target: 'memory', threshold, unit, classification }` (`src/main/performance-policy.ts` `Approval`).
2. **Every other performance threshold** stays a proposal (`threshold-unapproved`) until engineering approves its exact figure, and the startup target needs a named reference machine.
3. **Protection certification.** A protection row (`<target>:<capability>`, for example `macos-13-plus:screenshot-exclusion`) is certified only by an operator record
   after a native observation on that host; Linux X11 and Wayland have no window-exclusion API, so their rows stay unsupported or uncertified unless the operator
   records an explicit exception.
4. **The issuer.** The operator holds the evidence issuer key and configures its public half in `msgr-release-policy/1` (`MSGR_RELEASE_POLICY`); no issuer private
   key is, or may be, in this repository. The test issuer keys of `test/fixtures/release/make-evidence.mjs` are derived from fixed labels and are fixtures only.

## What the lane proved, and what it did not

Proved on one macOS arm64 host: the gate rejects missing, incomplete, simulated, tampered, stale-source, wrong-version, wrong-platform and wrong-digest evidence, an absent
signing identity, an unconfigured or mismatched updater, a missing native module, an untrusted issuer and every self-authorizing field (`test/release-gate.test.mjs`);
the real CLI refuses in this unconfigured tree (`test/release-check.test.mjs`, `test/fixtures/release/retained/<digest16>/release-gate-cases.json`); the workflow has no
route that skips the gate (`test/release-workflow.test.mjs`); the contract proposal is grounded in the production codec and its gate receipts are retained
(`test/release-contract.test.mjs`, `test/fixtures/contracts/release-receipts.json`).

Not proved, and never claimed: any signing, notarization, installer output, clean install, update, uninstall, native crypto/storage load on a target host, the execution
of `release.yml` on GitHub-hosted runners (including whether `windows-11-arm` and `macos-13` runners are available to the repository), or any publication.
