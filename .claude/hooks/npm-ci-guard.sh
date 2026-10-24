#!/bin/sh
# npm-ci-guard — subagents must install via `npm ci --ignore-scripts`.
# Fail CLOSED: any unreadable/unparseable payload blocks (exit 2).
# Main session (agent_type absent/empty) passes through.
command -v python3 >/dev/null 2>&1 || exit 2
exec python3 -c '
import json, re, sys
try:
    d = json.load(sys.stdin)
except Exception:
    sys.exit(2)
if not (d.get("agent_type") or "").strip():
    sys.exit(0)  # main session passthrough
cmd = (d.get("tool_input") or {}).get("command") or ""
if re.search(r"\bnpm\s+(install|i|add|update|up)\b", cmd) and "--ignore-scripts" not in cmd:
    sys.stderr.write("npm-ci-guard: use `npm ci --ignore-scripts` (pinned lockfile, no lifecycle scripts); fetch Electron via `node node_modules/electron/install.js`.\n")
    sys.exit(2)
sys.exit(0)
'
