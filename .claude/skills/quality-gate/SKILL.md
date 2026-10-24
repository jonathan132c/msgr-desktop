---
name: quality-gate
description: Use when running this project's full quality gate — every test, lint, typecheck and build command it ships.
---


The gate is `.claude/gate-plan.json` — the plan file is the contract; this skill documents it. Change the plan, then re-render this table and the CI steps from it; never edit one alone.

| name | kind | argv | cwd |
|---|---|---|---|
| install | setup | `npm ci --ignore-scripts` | . |
| gate | test | `npm run check` | . |

Run from the repository root, in order (cheapest first: every setup, then every check, then every test). Stop at the first required red and report it with the failing output verbatim — fix nothing. A non-zero exit IS the verdict.

**From a delivery lane**: `gate_advisory.py <instance> <repo> --ticket <key> --manifest-plan COMMITTED --manifest-out <manifest>`, then one `--run-phase <name>` per phase; the engine refuses any phase not in the plan, by name.

**Directly**: export the worker ceiling the lane exports, then launch each phase through the installed test-lifecycle wrapper with admission:

```bash
eval "$(python3 .claude/hooks/test_lifecycle.py gate-env | sed 's/^/export /')"
python3 .claude/hooks/test_lifecycle.py run --workspace "$PWD" --cwd . --mode mutate --phase install --timeout 7200 --admission -- npm ci --ignore-scripts
python3 .claude/hooks/test_lifecycle.py run --workspace "$PWD" --cwd . --mode read --phase gate --timeout 7200 --admission -- npm run check
```
