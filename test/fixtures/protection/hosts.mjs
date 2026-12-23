// Controlled inputs for the MSGR-12.2-DESKTOP suites: host identities and observations shaped exactly as the native probe writes them.
// Nothing here observes anything; an observation built here is a fixture (the tests tag it `native` to prove the report's rules, and
// `simulated` to prove those are refused), never evidence.
export const build = Object.freeze({ app: '0.1.0', electron: '45.0.0' });
export const probe = Object.freeze({ id: 'protection-native', schema: 'msgr-protection-native/1', sourceDigest: 'a'.repeat(64) });

export const macHost = (over = {}) => ({ os: 'darwin', osVersion: '15.4', distro: '', arch: 'arm64', compositor: 'quartz', build, probe, ...over });
export const win10Host = (over = {}) => ({ os: 'win32', osVersion: '10.0.19045', distro: '', arch: 'x64', compositor: 'dwm', build, probe, ...over });
export const win11Host = (over = {}) => ({ os: 'win32', osVersion: '10.0.22631', distro: '', arch: 'x64', compositor: 'dwm', build, probe, ...over });
export const linuxHost = (distro, compositor, over = {}) => ({ os: 'linux', osVersion: '12', distro, arch: 'x64', compositor, build, probe, ...over });

export const targets = Object.freeze(['macos-13-plus', 'windows-10', 'windows-11', 'debian-x64-x11', 'debian-x64-wayland', 'ubuntu-x64-x11', 'ubuntu-x64-wayland']);
export const capabilityWords = Object.freeze(['screenshot-exclusion', 'recording-history', 'view-once-window', 'reauth-password', 'reauth-touch-id',
  'reauth-windows-hello', 'reauth-linux', 'credential-storage']);

/** An executed native observation for `host`; `over` overrides any field. */
export const nativeObservation = (host, capability, result, over = {}) => ({ host, capability, result, source: 'native', executed: true, apiPresent: true,
  evidence: 'test/fixtures/protection/retained/0123456789abcdef/native-fixture.json', reason: 'observed', ...over });

export const loadModule = async (name) => { try { return await import(`../../../dist/main/${name}.js`); } catch { return null; } };
