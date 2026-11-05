// TEST BUILD ONLY (MSGR-12.13-DESKTOP): the pre-fix red run's driver, kept so the retained log can be reproduced. It loads
// the production ui.js verbatim (fixtures/workspace/workspace-ui.mjs `onboarding: true`), marks the account as needing
// onboarding (#onboarding data-state, as onboarding.js writes it from onboarding.status), shows the Conversations region (the
// linked signal) and reports what the window shows. Before MSGR-12.13-DESKTOP ui.js entered the workspace whenever the
// Conversations region showed, so a linked account without a username never saw the username screen: exit 1. Run with
// `node test/fixtures/onboarding/prefix-red.mjs`; retained output: fixtures/onboarding/retained/prefix-red-ui.log.
import { loadWorkspaceUi } from '../workspace/workspace-ui.mjs';

const ui = await loadWorkspaceUi({ onboarding: true });
ui.by('onboarding').dataset.state = 'onboarding';
ui.by('sync').hidden = false;
const shown = { view: ui.body.dataset.view, onboardingHidden: ui.by('onboarding').hidden };
process.stdout.write(`${JSON.stringify(shown)}\n`);
if (shown.view !== 'onboarding' || shown.onboardingHidden !== false) {
  process.stdout.write('RED: a linked account with no username did not get the username screen first\n');
  process.exitCode = 1;
} else process.stdout.write('GREEN: the username screen is the first screen\n');
