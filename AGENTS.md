# Messenger Desktop agent rules

This repository is the linked-device Electron/TypeScript client for macOS, Windows and Linux.
The product specification is `docs/product/desktop-spec.md`; the MSGR board owns ticket status
and dependencies. The current app is a development shell. Do not describe planned features as built.

- Keep the renderer sandboxed, context-isolated and without Node or direct filesystem/network access.
  New capabilities need explicit typed, validated boundaries. Protocol/storage crypto stays native.
- The phone owns registration, device-link authorization and backup recovery keys. Desktop never
  registers an account or creates, holds or restores a recovery key.
- Preserve end-to-end encryption, sealed-delivery requirements, encrypted managed storage and
  private diagnostics from the first affected feature. Do not log content, names, keys, SDP or ICE.
- Use the board's shared design exports and tokens; do not invent missing artboards or token values.
- Install dependencies with `npm ci --ignore-scripts`. Download the pinned Electron runtime explicitly
  with `node node_modules/electron/install.js` when a local UI launch is needed.
- Run the test file(s) you touched or that pin what you changed (`npm run build` once, then `node --test test/<file>.test.mjs ...`); PR CI runs typecheck, lint, build and every test (`node tools/node-test.mjs`) whole, and is the merge authority; the lane's local gate runs only the test files a ticket adds or changes. Prove behavior through production paths and controlled failures;
  unavailable OS/device/signing evidence remains incomplete.
- Digest-bound retained evidence (probe, layout, voice-notes, profile, profile edit, transcript, messages, search) lives under
  `<base>/<digest16>/` (`test/evidence-dir.mjs`): producers only add a directory and never delete a sibling, and write through
  `writeEvidence`, which refuses to rewrite a file main already holds (a set is write-once). The gate's setup phase
  (`node scripts/source-evidence.mjs`) heals every stale set by running its producers, drops stale sets only this branch
  ever had, and restores a stale set main holds (or held at the fork) file by file to its merge-base copy (origin/main's when
  the merge-base lacks it), so a ticket's net diff under the evidence roots is additions only and the weekly prune's deletion
  merges cleanly; re-running it is the way to regenerate. A failed heal undoes every evidence write of its run (the gate then
  fails red on a clean tree, not "incomplete"), so run it by hand only without WIP under the evidence roots. Evidence roots
  (`test/**/retained/`, `test/**/reports/`) hold only plain `.tap .json .png .log .md` files
  (`test/evidence-review-scope.test.mjs`): the review lane leaves them out of the reviewed diff, so code never goes there. Stale directories are removed only by the weekly `evidence-prune`
  workflow's deletions-only PR (or `node scripts/evidence-prune.mjs` from a clean tree, in a PR of its own). Never prune on a ticket or
  repair branch: git merges the branch's net diff, so a prune beside an added set reads as a rename and conflicts.
- Gantry owns generated `.claude/` artifacts. Change their canonical generator/input and regenerate.
