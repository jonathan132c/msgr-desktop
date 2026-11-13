---
name: quality-gate
description: Use when running this project's full quality gate — every test, lint, typecheck and build command it ships.
---


The gate is `.claude/gate-plan.json` — the plan file is the contract; this skill documents it. Change the plan, then re-render this table and the CI steps from it; never edit one alone.

| name | kind | argv | cwd |
|---|---|---|---|
| install | setup | `npm ci --ignore-scripts` | . |
| source-evidence | setup | `node --input-type=module -e 'const fs = await import("node:fs/promises"); const cp = await import("node:child_process"); const e = await import("./test/probe/evidence.mjs"); let r; try { r = JSON.parse(await fs.readFile(new URL(e.reportName(process.platform, process.arch), e.reportsDir), "utf8")); } catch {} const pkg = JSON.parse(await fs.readFile("package.json", "utf8")); const fresh = r?.sourceDigest === await e.launchDigest() && r?.electron === pkg.devDependencies.electron && Array.isArray(r?.checks) && r.checks.length === e.requiredChecks.length && e.requiredChecks.every((name, i) => r.checks[i]?.name === name && r.checks[i]?.pass === true); const install = cp.spawnSync(process.execPath, ["node_modules/electron/install.js"], {stdio:"inherit"}); if (install.status !== 0) process.exit(install.status ?? 1); if (!fresh) { const probe = cp.spawnSync(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "probe"], {stdio:"inherit"}); process.exit(probe.status ?? 1); } console.log("source-evidence: retained Electron report matches current sources and required checks");'` | . |
| typecheck | check | `npm run typecheck` | . |
| lint | check | `npm run lint` | . |
| build | check | `npm run build` | . |
| test | test | `node --test 'test/*.test.mjs'` | . |

Run from the repository root, in order (cheapest first: every setup, then every check, then every test). Stop at the first required red and report it with the failing output verbatim — fix nothing. A non-zero exit IS the verdict.

**From a delivery lane**: `gate_advisory.py <instance> <repo> --ticket <key> --manifest-plan COMMITTED --manifest-out <manifest>`, then one `--run-phase <name>` per phase; the engine refuses any phase not in the plan, by name.

**Directly**: launch each phase through the installed test-lifecycle wrapper with admission. The `--gate-env` flag applies the worker and queue limits reported by `python3 .claude/hooks/test_lifecycle.py gate-env`:

```bash
python3 .claude/hooks/test_lifecycle.py run --workspace . --cwd . --mode mutate --phase install --timeout 7200 --resource device --admission --gate-env -- npm ci --ignore-scripts
python3 .claude/hooks/test_lifecycle.py run --workspace . --cwd . --mode mutate --phase source-evidence --timeout 7200 --resource device --admission --gate-env -- node --input-type=module -e 'const fs = await import("node:fs/promises"); const cp = await import("node:child_process"); const e = await import("./test/probe/evidence.mjs"); let r; try { r = JSON.parse(await fs.readFile(new URL(e.reportName(process.platform, process.arch), e.reportsDir), "utf8")); } catch {} const pkg = JSON.parse(await fs.readFile("package.json", "utf8")); const fresh = r?.sourceDigest === await e.launchDigest() && r?.electron === pkg.devDependencies.electron && Array.isArray(r?.checks) && r.checks.length === e.requiredChecks.length && e.requiredChecks.every((name, i) => r.checks[i]?.name === name && r.checks[i]?.pass === true); const install = cp.spawnSync(process.execPath, ["node_modules/electron/install.js"], {stdio:"inherit"}); if (install.status !== 0) process.exit(install.status ?? 1); if (!fresh) { const probe = cp.spawnSync(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "probe"], {stdio:"inherit"}); process.exit(probe.status ?? 1); } console.log("source-evidence: retained Electron report matches current sources and required checks");'
python3 .claude/hooks/test_lifecycle.py run --workspace . --cwd . --mode read --phase typecheck --timeout 7200 --resource device --admission --gate-env -- npm run typecheck
python3 .claude/hooks/test_lifecycle.py run --workspace . --cwd . --mode read --phase lint --timeout 7200 --resource device --admission --gate-env -- npm run lint
python3 .claude/hooks/test_lifecycle.py run --workspace . --cwd . --mode read --phase build --timeout 7200 --resource device --admission --gate-env -- npm run build
python3 .claude/hooks/test_lifecycle.py run --workspace . --cwd . --mode read --phase test --timeout 7200 --resource device --admission --gate-env -- node --test 'test/*.test.mjs'
```
