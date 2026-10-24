#!/bin/sh
# npm-mutation-guard: subagents must not mutate the lockfile or run install scripts.
# Fail CLOSED: unreadable payload or missing interpreter exits 2 (block).
# Main session (agent_type absent/empty) passes through — manual dependency work is deliberate.
command -v python3 >/dev/null 2>&1 || exit 2
payload=$(cat) || exit 2
[ -n "$payload" ] || exit 2
python3 - "$payload" <<'PY'
import json, re, sys
try:
    data = json.loads(sys.argv[1])
except Exception:
    sys.exit(2)  # could not read the payload -> block, never silently allow
agent = str(data.get("agent_type") or "").strip()
if not agent:
    sys.exit(0)  # main session pass-through
cmd = str((data.get("tool_input") or {}).get("command") or "")
if re.search(r"\bnpm\s+(install|i|in|add|update|up|upgrade|uninstall|remove|rm|audit\s+fix)\b", cmd):
    sys.stderr.write("npm-mutation-guard: use 'npm ci --ignore-scripts'. Dependency changes (electron/typescript are pinned exact) go through a ticket and the main session.\n")
    sys.exit(2)
sys.exit(0)
PY
rc=$?
[ "$rc" -eq 0 ] && exit 0
exit 2
