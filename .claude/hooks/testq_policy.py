"""Pure admission decisions. Unknown/old device records stay exclusive during upgrades."""
import os
import re
import unicodedata

from testq_state import _order_key

CAPACITY = {'build': 2, 'ui': 2}


def ui_claim(rec):
    claim = rec.get('ui')
    if rec.get('resource') != 'device' or not isinstance(claim, dict):
        return None
    root, paths = claim.get('workspace'), claim.get('paths')
    if not isinstance(root, str) or not os.path.isabs(root) or os.path.normpath(root) != root:
        return None
    if claim.get('version') == 2:
        valid = (claim.get('kind') == 'android-managed' and claim.get('scope') == 'workspace'
                 and claim.get('device') == 'android-managed-global' and paths == [root]
                 and all(re.fullmatch(r'[0-9a-f]{64}', str(claim.get(k, '')))
                         for k in ('argv_sha256', 'config_sha256')))
        return claim if valid else None
    if claim.get('version') != 1 or not re.fullmatch(
            r'[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}', str(claim.get('device', ''))):
        return None
    if not isinstance(paths, list) or len(paths) != 2:
        return None
    for p in paths:
        if (not isinstance(p, str) or not os.path.isabs(p) or os.path.normpath(p) != p
                or p == root or os.path.commonpath([root, p]) != root):
            return None
    return claim


def units(rec):
    claim = ui_claim(rec)
    if claim:
        return {'build': 1, 'ui': 2} if claim['version'] == 2 else {'build': 0, 'ui': 1}
    if rec.get('resource') == 'build':
        return {'build': 1, 'ui': 0}
    if rec.get('resource') == 'device':
        return dict(CAPACITY)
    # Legacy work may hide a device/build, so it cannot overlap a newly classified UI run.
    return {'build': 1, 'ui': 2}


def _overlap(a, b):
    # Compare conservatively across macOS case/Unicode aliases, even on case-sensitive volumes.
    # Keep claim and execution paths unchanged. Normalize before AND after casefolding.
    a, b = (unicodedata.normalize('NFD', unicodedata.normalize('NFD', p).casefold())
            for p in (a, b))
    return os.path.commonpath([a, b]) in (a, b)


def workspace_conflict(a, b):
    # Build and UI have distinct quotas, but not necessarily distinct writable workspaces.
    ac, bc = ui_claim(a), ui_claim(b)
    if ac or bc:
        ar = (ac or {}).get('workspace') or a.get('workspace')
        br = (bc or {}).get('workspace') or b.get('workspace')
        if not ar or not br or not os.path.isabs(ar) or not os.path.isabs(br):
            return True
        return _overlap(ar, br)
    return False


def competes(a, b):
    au, bu = units(a), units(b)
    return any(au[k] and bu[k] for k in CAPACITY) or workspace_conflict(a, b)


def _ui_backfill(holders, ahead, request, cap):
    """Use one idle build lane while every older competitor is blocked by proven UI use.

    No second build may enter through this exception. Once UI occupancy ends, ordinary FIFO
    resumes, so a backfilled command must finish before another build can delay the older job.
    Unknown holders and smaller operator slot ceilings retain the conservative policy.
    """
    if request.get('resource') != 'build' or cap < sum(CAPACITY.values()):
        return False
    if not any(ui_claim(r) for _, r in holders) or any(units(r)['build'] and not ui_claim(r) for _, r in holders):
        return False
    used_ui = sum(units(r)['ui'] for _, r in holders)
    def blocked(r):
        if r.get('resource') in (None, 'device'):
            return used_ui + units(r)['ui'] > CAPACITY['ui']
        root = r.get('workspace')
        return (r.get('resource') == 'build' and isinstance(root, str)
                and os.path.isabs(root) and os.path.normpath(root) == root
                and any(ui_claim(h) and workspace_conflict(r, h) for _, h in holders))
    return all(blocked(r) for _, r in ahead)


def may_admit(holders, waiters, me, cap, overloaded):
    holders = [(t, r if isinstance(r, dict) else {}) for t, r in holders]
    waiters = [(t, r if isinstance(r, dict) else {}) for t, r in waiters]
    request = next((r for t, r in waiters if _order_key(t, r) == me), {})
    ahead = [w for w in waiters if _order_key(*w) < me and
             (cap < sum(CAPACITY.values()) or competes(request, w[1]))]
    if ahead and not _ui_backfill(holders, ahead, request, cap):
        return False, f'behind {len(ahead)} competing waiter(s) (FIFO)'
    # Preserve legacy forward progress and optional valve behavior when this is truly alone.
    if not holders:
        return True, 'queue empty'
    used = {k: sum(units(r)[k] for _, r in holders) for k in CAPACITY}
    need = units(request)
    if request.get('resource') or any(r.get('resource') for _, r in holders):
        for k in CAPACITY:
            if used[k] + need[k] > CAPACITY[k]:
                return False, f'{used[k]}/{CAPACITY[k]} {k} units held; requesting {need[k]}'
    claim = ui_claim(request)
    for _, holder in holders:
        other = ui_claim(holder)
        if claim and other:
            if claim['device'] == other['device']:
                return False, 'simulator is already reserved'
            if any(_overlap(p, q) for p in claim['paths'] for q in other['paths']):
                return False, 'UI artifact directory is already reserved'
        elif (claim or other) and workspace_conflict(request, holder):
            return False, 'UI workspace overlaps another reservation'
    if len(holders) >= cap:
        return False, f'{len(holders)}/{cap} slots held, {len(waiters)} waiting'
    if overloaded():
        return False, 'host load over TESTQ_LOAD_RATIO'
    return True, f'admitted ({len(holders) + 1}/{cap} slots)'
