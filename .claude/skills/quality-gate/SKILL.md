---
name: quality-gate
description: Use when running this project's full quality gate — every test, lint, typecheck and build command it ships.
---

# quality-gate

The gate is `.claude/gate-plan.json` — the plan file is the contract; this skill documents it. Change the plan, then re-render this table and the CI steps from it; never edit one alone.

| name | kind | argv | cwd |
|---|---|---|---|
| install | setup | `npm ci --ignore-scripts` | . |
| source-evidence | setup | `node scripts/source-evidence.mjs` | . |
| typecheck | check | `npm run typecheck` | . |
| lint | check | `npm run lint` | . |
| build | check | `npm run build` | . |
| test | test | `node scripts/gate/node-test.mjs` | . |

`test` is every `test/*.test.mjs` (none boots Electron). Hosted CI runs every check and `test` whole. The delivery lane's local gate is narrow: setup and check phases plus `test-changed` (the plan's `test` with only the test files the ticket added or changed).

Run from the repository root, in order (cheapest first: every setup, then every check, then every test). Stop at the first required red and report it with the failing output verbatim — fix nothing. A non-zero exit IS the verdict.

**From a delivery lane**: `gate_advisory.py <instance> <repo> --ticket <key> --manifest-plan COMMITTED --manifest-out <manifest>`, then one `--run-phase <name>` per phase; the engine refuses any phase not in the plan, by name.

**Directly**: launch each phase through the installed test-lifecycle wrapper with admission. The `--gate-env` flag applies the worker and queue limits reported by `python3 .claude/hooks/test_lifecycle.py gate-env`:

```bash
python3 .claude/hooks/test_lifecycle.py run --workspace . --cwd . --mode mutate --phase install --timeout 7200 --resource device --admission --gate-env -- npm ci --ignore-scripts
python3 .claude/hooks/test_lifecycle.py run --workspace . --cwd . --mode mutate --phase source-evidence --timeout 7200 --resource device --admission --gate-env -- node scripts/source-evidence.mjs
python3 .claude/hooks/test_lifecycle.py run --workspace . --cwd . --mode read --phase typecheck --timeout 7200 --resource device --admission --gate-env -- npm run typecheck
python3 .claude/hooks/test_lifecycle.py run --workspace . --cwd . --mode read --phase lint --timeout 7200 --resource device --admission --gate-env -- npm run lint
python3 .claude/hooks/test_lifecycle.py run --workspace . --cwd . --mode read --phase build --timeout 7200 --resource device --admission --gate-env -- npm run build
python3 .claude/hooks/test_lifecycle.py run --workspace . --cwd . --mode read --phase test --timeout 7200 --resource device --admission --gate-env -- node scripts/gate/node-test.mjs
```
