"""Recognize only an owned, kernel-identified ADB server from the configured SDK."""
from __future__ import annotations

import ctypes
import os
import re
from pathlib import Path
from typing import Any

from test_lifecycle_process import kernel_argv, kernel_executable
from test_lifecycle_state import alive

SERVER_ARGS = ['adb', '-L', 'tcp:5037', 'fork-server', 'server', '--reply-fd']


def _property_value(value: str) -> str:
    # Android local.properties uses Java escaping (not shell expansion).
    if re.search(r'\\(?![\\ :!=#])', value):
        raise ValueError('unsupported SDK property escape')
    return re.sub(r'\\([\\ :!=#])', r'\1', value)


def configured_adb(workspace: str) -> Path | None:
    candidates = [os.environ[key] for key in ('ANDROID_HOME', 'ANDROID_SDK_ROOT')
                  if key in os.environ]
    properties = Path(workspace) / 'local.properties'
    if properties.exists() or properties.is_symlink():
        found = []
        for line in properties.read_text().splitlines():
            line = line.strip()
            if not line or line.startswith(('#', '!')):
                continue
            match = re.fullmatch(r'sdk\.dir\s*[:=]\s*(.*)', line)
            if match:
                found.append(_property_value(match[1]))
            elif re.match(r'sdk[.\\\s]', line):
                raise ValueError('ambiguous SDK property')
        if len(found) > 1:
            raise ValueError('duplicate SDK property')
        candidates.extend(found)
    if not candidates or any(not value or not Path(value).is_absolute() for value in candidates):
        return None
    roots = {Path(value).resolve(strict=True) for value in candidates}
    if len(roots) != 1:
        return None
    expected = (roots.pop() / 'platform-tools/adb').resolve(strict=True)
    return expected if expected.is_file() else None


def managed_adb_helper(who: dict[str, Any], owned: dict[int, dict[str, Any]],
                       workspace: str) -> dict[str, Any] | None:
    try:
        pid = who.get('pid')
        if type(pid) is not int or pid <= 0 or owned.get(pid) != who or not alive(who):
            return None
        expected = configured_adb(workspace)
        executable = kernel_executable(pid)
        argv = kernel_argv(pid)
        if (expected is None or executable is None or executable.resolve(strict=True) != expected
                or not isinstance(argv, list) or len(argv) != 7 or argv[:6] != SERVER_ARGS
                or not re.fullmatch(r'[1-9][0-9]*', argv[6]) or not alive(who)):
            return None
        return {'pid': pid, 'start': who['start'], 'kind': 'android-adb',
                'executable': str(expected)}
    except (OSError, ValueError, TypeError, AttributeError, KeyError, ctypes.ArgumentError):
        return None
