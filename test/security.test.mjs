import test from 'node:test';
import assert from 'node:assert/strict';
import { windowPreferences, mayNavigate, mayRequest, windowOpenAction, permissionDecision } from '../dist/main/security.js';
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
test('webPreferences carry no preload or extra key beyond the pinned set', () => {
  assert.deepEqual(Object.keys(windowPreferences()).sort(),
    ['allowRunningInsecureContent', 'contextIsolation', 'nodeIntegration', 'sandbox', 'webSecurity', 'webviewTag']);
});
test('the request filter admits only bundled renderer file: loads and devtools: loads', () => {
  const root = 'file:///app/dist/renderer/';
  for (const url of [root + 'index.html', root + 'shell.css', 'devtools://devtools/bundled/inspector.html']) assert.equal(mayRequest(url, root), true, url);
  for (const url of ['https://example.com', 'http://localhost:3000', 'ws://example.com', 'wss://example.com',
    'blob:file:///x', 'data:text/html,x', 'chrome://gpu', 'FILE-not-a-scheme://x', '']) assert.equal(mayRequest(url, root), false, url);
});
test('the request filter refuses every file: read outside the bundled renderer directory', () => {
  const root = 'file:///app/dist/renderer/';
  for (const url of ['file:///etc/hosts', 'file:///C:/Windows/System32/drivers/etc/hosts', 'file:///app/dist/main/main.js',
    'file:///app/dist/preload/preload.cjs', 'file:///app/dist/renderer-evil/index.html', 'file:///app/dist/renderer',
    root + '../main/main.js', root + '%2e%2e/main/main.js', root + '.%2E/main/main.js', root + '..%2fmain%2fmain.js',
    root + '..%5Cmain%5Cmain.js', root + '..\\main\\main.js', 'file://evil-host/app/dist/renderer/index.html',
    'file:/app/dist/main/main.js']) assert.equal(mayRequest(url, root), false, url);
});
test('the request filter fails closed on a malformed renderer root', () => {
  for (const root of ['', 'file:///app/dist/renderer', 'https://example.com/', 'file://host/app/']) {
    assert.equal(mayRequest('file:///app/dist/renderer/index.html', root), false, root);
  }
});
test('the renderer CSP admits only bundled scripts and the page loads exactly the two reviewed ones, no inline script', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]*)"/)?.[1];
  assert.equal(csp, "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'");
  // update.js (MSGR-16.17-DESKTOP) and diagnostics.js (MSGR-16.15-DESKTOP), both external and empty-bodied.
  assert.deepEqual([...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)].map((m) => [m[1].trim(), m[2]]),
    [['src="./update.js" defer', ''], ['src="./diagnostics.js"', '']]);
  assert.doesNotMatch(html, /\son[a-z]+=/i, 'no inline event handlers');
  for (const script of ['update.js', 'diagnostics.js']) {
    const ui = await readFile(new URL(`../src/renderer/${script}`, import.meta.url), 'utf8');
    assert.doesNotMatch(ui, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|fetch\(|XMLHttpRequest|WebSocket/, script);
    assert.match(ui, /^'use strict';\n/, script); assert.match(ui, /\n\(\(\) => \{\n[\s\S]*\n\}\)\(\);\n$/, `${script} wrapped: adds no global`);
  }
});
test('every window.open is denied and every permission request/check is refused', () => {
  assert.deepEqual(windowOpenAction(), { action: 'deny' });
  assert.equal(permissionDecision(), false);
});
