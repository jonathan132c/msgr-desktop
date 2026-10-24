import test from 'node:test';
import assert from 'node:assert/strict';
import { windowPreferences, mayNavigate } from '../dist/main/security.js';
test('renderer keeps the Chromium sandbox and has no Node or webview surface', () => {
  const p = windowPreferences();
  assert.equal(p.sandbox, true); assert.equal(p.contextIsolation, true);
  assert.equal(p.nodeIntegration, false); assert.equal(p.webSecurity, true);
  assert.equal(p.allowRunningInsecureContent, false); assert.equal(p.webviewTag, false);
});
test('navigation cannot leave the exact bundled entrypoint', () => {
  const entry = 'file:///app/dist/renderer/index.html';
  assert.equal(mayNavigate(entry, entry), true);
  for (const url of ['https://example.com', 'javascript:alert(1)', 'file:///etc/passwd', entry + '?remote=1']) {
    assert.equal(mayNavigate(url, entry), false);
  }
});
