// `npm run voice-record:native-evidence -- --scenario <name>` (MSGR-14.13-DESKTOP): records an UNMET attended prerequisite.
// A procedure, a fake capture device or a controlled permission port can never turn a native observation into a pass: the
// MSGR operator runs docs/manual-tests.md's attended microphone check on a credentialed, signed native host and retains it.
import { mkdir, writeFile } from 'node:fs/promises';
import { digest, nativeScenarios, retained } from '../fixtures/voice-record/evidence.mjs';
const scenario = process.argv[process.argv.indexOf('--scenario') + 1];
if (!nativeScenarios.includes(scenario)) throw new Error(`voice record native scenario required: ${nativeScenarios.join(' | ')}`);
const requirements = {
  'os-microphone-permission': 'Signed build (NSMicrophoneUsageDescription, com.apple.security.device.audio-input) on macOS 13+, Windows 10/11 and Linux: first Record asks the OS in context; Deny leaves recording off; Allow records. Needs the operator and signing credentials.',
  'physical-microphone': 'A physical built-in and a USB microphone: the chosen one records, unplugging it mid-note ends the note as unavailable, nothing falls back to the other.',
  'os-lock': 'Physically lock the native host while recording: capture stops at once and nothing is kept. Synthetic powerMonitor events do not qualify.',
  'phone-playback': 'Real MSGR-5.5-IOS phone with linked test credentials: a desktop-recorded note plays on the phone.',
  'attended-release': 'MSGR operator, signed release packages and credentials on every OS floor; observe the recording UI with keyboard and assistive technology.',
};
await mkdir(retained, { recursive: true });
await writeFile(new URL(`native-${process.platform}-${process.arch}-${scenario}.json`, retained), JSON.stringify({ schema: 'msgr-voice-record-native/1',
  scenario, sourceDigest: await digest(), host: `${process.platform}-${process.arch}`, status: 'incomplete', observed: false,
  reason: requirements[scenario], recordedAt: new Date().toISOString() }, null, 2) + '\n');
process.stdout.write('Voice recording native observation remains incomplete; an MSGR operator must retain the actual observation.\n');
