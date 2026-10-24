#!/usr/bin/env python3
"""gate_contract.py — a target repo's own CI fails when its gate pieces drift from its plan.

DK-55.5-FORGE. A scaffolded repo carries its gate three times: `.claude/gate-plan.json` (the
contract the lane's gate engine holds it to), the `/quality-gate` skill's phase table (which
documents it), and the job steps between the `# >>> gantry gate-plan phases` / `# <<< gantry
gate-plan phases` markers of `.github/workflows/claude-quality-gate.yml` (which CI runs). Nothing
on the target's side noticed when one of the three was edited alone, and the kit's fleet validator
(check-fleet-drift) only runs on a machine that has the fleet checked out. The generated CI
workflow therefore runs THIS script as its first step: it re-derives the plan from the skill and
from the workflow, compares both to the plan file, and exits 1 naming the FIRST differing step —
so a target cannot drift from its own plan without its own CI saying so.

SELF-CONTAINED ON PURPOSE. A target carries no kit engine, so the two small readers below re-state
the kit's (`gate_inventory.compile_skill`'s table rows and `gate_plan_gen.ci_steps`' region parse)
in pure stdlib. The kit pins them to agree: test/run.d/35b-gate-contract.sh runs this file against
targets rendered by the kit's own generator code. Copied byte-for-byte from
`.claude/templates/hooks/gate_contract.py`; check-hooks and check-fleet-drift hold the copy to it.

Usage: python3 .claude/hooks/gate_contract.py [--root DIR]
Exit 0 conformant (or no plan and no plan-rendered pieces: nothing to hold) · 1 the first
mismatch, named · 2 a piece exists but cannot be read.
"""
from __future__ import annotations

import argparse
import json
import shlex
import sys
from pathlib import Path

PLAN_FILE = ".claude/gate-plan.json"
SKILL_FILE = ".claude/skills/quality-gate/SKILL.md"
CI_FILE = ".github/workflows/claude-quality-gate.yml"
BEGIN = "# >>> gantry gate-plan phases"
END = "# <<< gantry gate-plan phases"
KINDS = ("setup", "check", "test")


class Unreadable(Exception):
    """A gate piece exists but cannot be parsed (exit 2)."""


def load_plan(path):
    """[{name, kind, argv, cwd}] from the plan file; Unreadable names the first problem."""
    try:
        raw = json.loads(path.read_text())
    except (OSError, ValueError) as e:
        raise Unreadable(f"{PLAN_FILE}: unreadable ({e})") from e
    phases = raw.get("phases") if isinstance(raw, dict) and raw.get("version") == 1 else None
    if not isinstance(phases, list) or not phases:
        raise Unreadable(f"{PLAN_FILE}: must be {{\"version\": 1, \"phases\": [...]}} with phases")
    rows = []
    for i, p in enumerate(phases, 1):
        ok = (isinstance(p, dict) and set(p) == {"name", "kind", "argv", "cwd"}
              and isinstance(p["name"], str) and p["kind"] in KINDS and isinstance(p["cwd"], str)
              and isinstance(p["argv"], list) and p["argv"]
              and all(isinstance(a, str) for a in p["argv"]))
        if not ok:
            raise Unreadable(f"{PLAN_FILE}: phase {i} must have a name, a kind ({'/'.join(KINDS)}), "
                             "a non-empty argv string list and a cwd")
        rows.append({"name": p["name"], "kind": p["kind"], "argv": list(p["argv"]), "cwd": p["cwd"]})
    return rows


def skill_rows(text):
    """[{name, kind, argv, cwd}] from the skill's `| name | kind | argv | cwd |` table, or None."""
    rows, in_table, seen = [], False, False
    for line in text.splitlines():
        head = [c.strip().lower() for c in line.strip().strip("|").split("|")]
        if line.startswith("|") and head[:3] == ["name", "kind", "argv"]:
            if seen:
                raise Unreadable(f"{SKILL_FILE}: more than one phase table")
            in_table = seen = True
            continue
        if not in_table:
            continue
        if not line.startswith("|"):
            in_table = False
            continue
        cells = [c.strip().strip("`") for c in line.strip().strip("|").split("|")]
        if cells[0].startswith("-"):
            continue
        if len(cells) < 3 or cells[1] not in KINDS:
            raise Unreadable(f"{SKILL_FILE}: malformed phase row {line.strip()!r}")
        try:
            argv = shlex.split(cells[2])
        except ValueError as e:
            raise Unreadable(f"{SKILL_FILE}: phase {cells[0]!r} argv does not parse ({e})") from e
        cwd = (cells[3] if len(cells) > 3 else "") or "."
        rows.append({"name": cells[0], "kind": cells[1], "argv": argv, "cwd": cwd})
    return rows if seen else None


def _unscalar(text):
    text = text.strip()
    if text.startswith('"'):
        try:
            return json.loads(text)
        except ValueError as e:
            raise Unreadable(f"{CI_FILE}: bad quoted value {text!r} ({e})") from e
    return text


def ci_rows(text):
    """[{name, run, cwd}] from the workflow's gate-plan phase region, or None (no region)."""
    lines = text.split("\n")
    starts = [i for i, ln in enumerate(lines) if ln.strip() == BEGIN]
    ends = [i for i, ln in enumerate(lines) if ln.strip() == END]
    if not starts and not ends:
        return None
    if len(starts) != 1 or len(ends) != 1 or ends[0] < starts[0]:
        raise Unreadable(f"{CI_FILE}: needs exactly one '{BEGIN}' ... '{END}' region")
    steps = []
    for ln in lines[starts[0] + 1:ends[0]]:
        s = ln.strip()
        if s.startswith("- name:"):
            steps.append({"name": _unscalar(s[len("- name:"):]), "run": None, "cwd": "."})
        elif steps and s.startswith("run:"):
            steps[-1]["run"] = _unscalar(s[len("run:"):])
        elif steps and s.startswith("working-directory:"):
            steps[-1]["cwd"] = _unscalar(s[len("working-directory:"):])
        elif s and not s.startswith("#"):
            raise Unreadable(f"{CI_FILE}: unexpected line in the phase region: {ln.strip()!r}")
    return steps


def _show(row):
    if row is None:
        return "(absent)"
    if "run" in row:
        return f"run {row['run']!r} (cwd {row['cwd']})"
    return f"{row['kind']} {shlex.join(row['argv'])} (cwd {row['cwd']})"


def first_difference(where, want, got):
    """'' when equal, else one line naming the first differing step and both sides."""
    for i in range(max(len(want), len(got))):
        w = want[i] if i < len(want) else None
        g = got[i] if i < len(got) else None
        if w != g:
            name = (w or g or {})["name"]
            return (f"{where}: step {i + 1} {name!r} differs from {PLAN_FILE} — "
                    f"plan: {_show(w)}; {where}: {_show(g)}")
    return ""


def check(root):
    """(exit code, lines) for the target at `root`."""
    plan_path, skill_path, ci_path = root / PLAN_FILE, root / SKILL_FILE, root / CI_FILE
    skill = skill_rows(skill_path.read_text()) if skill_path.is_file() else None
    ci = ci_rows(ci_path.read_text()) if ci_path.is_file() else None
    if not plan_path.is_file():
        if skill is None and ci is None:
            return 0, [f"gate contract: no {PLAN_FILE} and no plan-rendered pieces — nothing to hold"]
        side = SKILL_FILE if skill is not None else CI_FILE
        return 1, [f"gate contract: {side} carries plan phases but {PLAN_FILE} is missing"]
    plan = load_plan(plan_path)
    if skill is None:
        return 1, [f"gate contract: {SKILL_FILE} has no `| name | kind | argv | cwd |` phase table "
                   f"documenting {PLAN_FILE}"]
    if ci is None:
        return 1, [f"gate contract: {CI_FILE} has no '{BEGIN}' region running {PLAN_FILE}"]
    problem = first_difference(SKILL_FILE, plan, skill)
    if not problem:
        want = [{"name": p["name"], "run": shlex.join(p["argv"]), "cwd": p["cwd"]}
                for p in plan if p["kind"] != "setup"]
        problem = first_difference(CI_FILE, want, ci)
    if problem:
        return 1, [f"gate contract: {problem}"]
    return 0, [f"gate contract: {len(plan)} phase(s) — {SKILL_FILE} and {CI_FILE} equal {PLAN_FILE}"]


def main(argv=None):
    ap = argparse.ArgumentParser(description="fail when the gate skill or CI drift from the plan")
    ap.add_argument("--root", default=".", help="the repository root (default: cwd)")
    a = ap.parse_args(argv)
    try:
        code, lines = check(Path(a.root))
    except (OSError, Unreadable) as e:
        print(f"gate contract: could not run — {e}")
        return 2
    for line in lines:
        print(line)
    return code


if __name__ == "__main__":
    sys.exit(main())
