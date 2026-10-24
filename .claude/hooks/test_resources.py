"""Shared execution policy, independent of output compression and model relays."""
import os
import re
import shlex


def queue_seconds(env=None):
    try:
        return max(1, min(3600, int((os.environ if env is None else env).get('TESTQ_RESOURCE_WAIT_MAX', '3600'))))
    except ValueError:
        return 3600


def npm_setup(argv):
    """Only direct, bounded npm ci options; scripts and other npm commands stay opaque."""
    return (len(argv) >= 2 and os.path.basename(argv[0]) == 'npm' and argv[1] == 'ci'
            and all(arg in {'--ignore-scripts', '--prefer-offline', '--no-audit', '--no-fund'}
                    for arg in argv[2:]))


def resource_for(argv, default=None):
    # Opaque gate scripts are explicitly admitted by the engine. Native commands inside a shell
    # also take capacity; this parser only schedules, it never changes permission approval.
    if npm_setup(argv) and '--ignore-scripts' in argv:
        return 'build'
    text = ' '.join(str(a) for a in argv).lower()
    if argv and os.path.basename(argv[0]) in ('gradle', 'gradlew'):
        # Compiling instrumentation sources does not boot a device. A mixed invocation
        # retains exclusivity when any task actually executes instrumentation tests.
        return 'build' if _gradle_build(argv) else 'device'
    if re.search(r'androidtest|connected\w*test|\bemulator\b|\bsimctl\b|\bappium\b', text):
        return 'device'
    if 'xcodebuild' in text and re.search(r'\btest(?:-without-building)?\b', text):
        return 'device'
    if re.search(r'\b(?:gradlew?|xcodebuild|swift)\b', text):
        return 'build'
    return default


def direct_build(argv):
    """Positive admission proof; opaque wrappers and unfamiliar task names stay exclusive."""
    if not argv:
        return False
    if npm_setup(argv):
        return '--ignore-scripts' in argv
    name = os.path.basename(argv[0])
    if name == 'swift':
        return argv[1:2] in (['build'], ['test'])
    if name == 'xcodebuild':
        return ('build-for-testing' in argv[1:] or 'build' in argv[1:]) and resource_for(argv) == 'build'
    if name not in ('gradle', 'gradlew') or resource_for(argv) != 'build':
        return False
    return True


def _gradle_build(argv):
    """Recognize build/host-test tasks; unknown plugins and device aggregates stay exclusive."""
    tasks, i = [], 1
    while i < len(argv):
        arg = argv[i]
        if arg in ('--tests', '--max-workers'):
            if i + 1 >= len(argv):
                return False
            i += 2
            continue
        if arg.startswith('--max-workers=') or arg in (
                '--continue', '--no-daemon', '--stacktrace', '--info', '--offline', '--rerun-tasks'):
            i += 1
            continue
        if not re.fullmatch(r':?(?:[\w.-]+:)*[\w-]+', arg):
            return False
        task = arg.rsplit(':', 1)[-1]
        if not re.fullmatch(r'clean|build|check|test|(?:assemble|compile|lint)\w*|test\w*UnitTest', task):
            return False
        tasks.append(task)
        i += 1
    return bool(tasks)


def bounded_command(argv, env):
    """A fixed per-build budget; preserves tighter caller limits and rejects ambiguous values."""
    argv, env = list(argv), dict(env)
    # System property covers Gradle launched by shell scripts too. Explicit CLI limits are
    # normalized for direct invocations, since Gradle gives those precedence over properties.
    options = re.sub(r'(?:^|\s)-Dorg\.gradle\.workers\.max=\S+', '', env.get('GRADLE_OPTS', ''))
    env['GRADLE_OPTS'] = options.strip() + ' -Dorg.gradle.workers.max=4'
    direct = argv and os.path.basename(argv[0]) in ('gradle', 'gradlew')
    if not direct:
        # Never rewrite shell source. Reject a visible CLI override the property cannot cap.
        for arg in argv:
            tokens = shlex.split(arg) if '--max-workers' in arg else []
            for i, token in enumerate(tokens):
                if token == '--max-workers' or token.startswith('--max-workers='):
                    value = token.split('=', 1)[1] if '=' in token else tokens[i + 1] if i + 1 < len(tokens) else ''
                    if not value.isdecimal() or not 1 <= int(value) <= 4:
                        raise ValueError('shell Gradle --max-workers must be an explicit integer from 1 to 4')
    if direct:
        limit, cleaned, i = 4, [], 0
        while i < len(argv):
            a = argv[i]
            if a == '--max-workers' or a.startswith('--max-workers='):
                value = a.split('=', 1)[1] if '=' in a else argv[i + 1]
                limit = min(limit, max(1, int(value)))
                i += 1 if '=' in a else 2
                continue
            cleaned.append(a)
            i += 1
        argv = [*cleaned, f'--max-workers={limit}']
    return argv, env
