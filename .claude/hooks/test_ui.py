"""Prove the narrow native Xcode command shape eligible for two isolated UI lanes.

No CLI claim can opt into this policy. Unknown commands retain their device reservation.
Discovery happens before any registry/queue lock; these are scheduling claims, not a sandbox.
"""
import json
import re
import shutil
import subprocess
from pathlib import Path

_UUID = re.compile(r'[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}\Z')
_VALUES = {'-project', '-workspace', '-scheme', '-destination', '-derivedDataPath', '-resultBundlePath',
           '-parallel-testing-enabled', '-maximum-concurrent-test-simulator-destinations'}
_PACKAGE = ['-disableAutomaticPackageResolution', '-onlyUsePackageVersionsFromResolvedFile',
            '-skipPackageUpdates']


def _xcrun(args, env):
    done = subprocess.run(['/usr/bin/xcrun', *args], env=env, capture_output=True,
                          text=True, timeout=5, check=False)
    if done.returncode:
        raise ValueError('Xcode discovery failed')
    return done.stdout.strip()


def _native(argv, env):
    found = shutil.which(argv[0], path=env.get('PATH'))
    if not found:
        raise ValueError('executable unavailable')
    executable = Path(found).resolve(strict=True)
    args = argv[1:]
    if executable == Path('/usr/bin/xcrun') and args[:1] == ['xcodebuild']:
        args = args[1:]
    elif executable.name != 'xcodebuild':
        raise ValueError('not direct Xcode')
    native = Path(_xcrun(['--find', 'xcodebuild'], env)).resolve(strict=True)
    if executable not in (native, Path('/usr/bin/xcodebuild'), Path('/usr/bin/xcrun')):
        raise ValueError('not native Xcode')
    return str(native), args


def _options(args):
    values, selectors = {}, []
    i, actions = 0, 0
    while i < len(args):
        word = args[i]
        if word == 'test-without-building':
            actions += 1
            i += 1
            continue
        if word in _PACKAGE:
            i += 1
            continue
        if word == '-quiet' or re.fullmatch(r'-(?:only|skip)-testing:[\w./-]+', word):
            selectors.append(word)
            i += 1
            continue
        if word not in _VALUES or word in values or i + 1 >= len(args):
            raise ValueError('unknown/duplicate Xcode option')
        if args[i + 1].startswith('-'):
            raise ValueError('option used as an option value')
        values[word] = args[i + 1]
        i += 2
    required = {'-scheme', '-destination', '-derivedDataPath', '-resultBundlePath'}
    if (actions != 1 or len({'-project', '-workspace'} & values.keys()) != 1
            or not required <= values.keys() or not all(values.values())):
        raise ValueError('missing isolation options')
    if values.get('-parallel-testing-enabled', 'NO') != 'NO':
        raise ValueError('internal parallelism requested')
    if values.get('-maximum-concurrent-test-simulator-destinations', '1') != '1':
        raise ValueError('multiple simulators requested')
    return values, selectors


def _device(destination, env):
    parts = [p.strip().split('=', 1) for p in destination.split(',')]
    if any(len(p) != 2 for p in parts) or len({p[0] for p in parts}) != len(parts):
        raise ValueError('malformed simulator destination')
    fields = dict(parts)
    if fields.get('platform') != 'iOS Simulator':
        raise ValueError('not an iOS simulator')
    if set(fields) not in ({'platform', 'id'}, {'platform', 'name', 'OS'}):
        raise ValueError('ambiguous simulator destination')
    if 'id' in fields and not _UUID.fullmatch(fields['id']):
        raise ValueError('invalid simulator ID')
    if 'OS' in fields and not re.fullmatch(r'\d+(?:\.\d+){1,2}', fields['OS']):
        raise ValueError('unversioned simulator name')
    devices = json.loads(_xcrun(['simctl', 'list', 'devices', 'available', '--json'], env))['devices']
    matches = []
    for runtime, rows in devices.items():
        if not runtime.startswith('com.apple.CoreSimulator.SimRuntime.iOS-'):
            continue
        for dev in rows:
            if not dev.get('isAvailable') or not _UUID.fullmatch(dev.get('udid', '')):
                continue
            if 'id' in fields:
                match = dev['udid'].lower() == fields['id'].lower()
            else:
                version = runtime.rsplit('iOS-', 1)[-1].replace('-', '.')
                match = version == fields['OS'] and dev.get('name') == fields['name']
            if match:
                matches.append(dev['udid'].upper())
    if len(matches) != 1:
        raise ValueError('simulator not uniquely available')
    return matches[0]


def prepare_ui(argv, cwd, workspace, env):
    """Return (pinned argv, claim) or the original argv and None, conservatively."""
    original = list(argv)
    if argv and Path(argv[0]).name == 'gradlew':
        from test_ui_android import prepare_android
        return prepare_android(argv, cwd, workspace, env)
    if not argv or Path(argv[0]).name not in ('xcodebuild', 'xcrun'):
        return original, None
    try:
        native, args = _native(original, env)
        values, selectors = _options(args)
        root = Path(workspace).resolve(strict=True)
        container = '-workspace' if '-workspace' in values else '-project'
        project = (Path(cwd) / values[container]).resolve()
        paths = [(Path(cwd) / values[k]).resolve() for k in ('-derivedDataPath', '-resultBundlePath')]
        if any(p == root or root not in p.parents for p in [project, *paths]):
            raise ValueError('artifact/project escapes workspace')
        device = _device(values['-destination'], env)
        values.update({'-destination': f'platform=iOS Simulator,id={device}',
                       container: str(project), '-derivedDataPath': str(paths[0]),
                       '-resultBundlePath': str(paths[1]), '-parallel-testing-enabled': 'NO',
                       '-maximum-concurrent-test-simulator-destinations': '1'})
        pinned = [native, 'test-without-building']
        for key, value in values.items():
            pinned.extend([key, value])
        return [*pinned, *selectors, *_PACKAGE], {
            'version': 1, 'device': device, 'workspace': str(root), 'paths': list(map(str, paths))}
    except (OSError, ValueError, KeyError, TypeError, AttributeError, subprocess.SubprocessError):
        return original, None
