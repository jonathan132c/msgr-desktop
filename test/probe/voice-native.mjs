// Records unmet attended prerequisites. A procedure or generated fixture can never turn a native observation into a pass.
import { mkdir, writeFile } from 'node:fs/promises';
import { digest, nativeScenarios, retained } from '../fixtures/voice-notes/evidence.mjs';
const scenario = process.argv[process.argv.indexOf('--scenario') + 1];
if (!nativeScenarios.includes(scenario)) throw new Error('voice native scenario required');
const requirements = {
  'os-lock': 'Physically lock the native host while a received note is audible; operator observes immediate silence and resource removal. Synthetic powerMonitor events do not qualify.',
  unlink: 'Linked test account and native output; operator confirms Unlink while audio is audible, observes silence before network waits, then verifies the shared wipe.',
  'phone-received': 'Real MSGR-5.5-IOS phone, linked test credentials and relay/object-store service; send AAC/M4A from phone and exercise desktop playback, pause and rates.',
  'attended-release': 'MSGR operator, signed release packages and required credentials on macOS 13+, Windows 10/11 and supported Linux; observe native audio, keyboard and assistive technology.',
};
await mkdir(retained, { recursive: true });
await writeFile(new URL(`native-${process.platform}-${process.arch}-${scenario}.json`, retained), JSON.stringify({ schema: 'msgr-voice-native/1',
  scenario, sourceDigest: await digest(), host: `${process.platform}-${process.arch}`, status: 'incomplete', observed: false,
  reason: requirements[scenario], recordedAt: new Date().toISOString() }, null, 2) + '\n');
process.stdout.write('Voice native observation remains incomplete; an MSGR operator must retain the actual observation.\n');
