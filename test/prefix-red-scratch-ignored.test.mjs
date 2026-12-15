import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// MSGR-11.253-DESKTOP: the prefix-red scripts export a base tree into ./.prefix-red inside the checkout and remove it in a finally;
// a crashed run leaves it behind, so it must be gitignored (as the other scratch dirs are). This reads sources as text and never
// runs a script (they need a base commit and write retained evidence).
const root = fileURLToPath(new URL('../', import.meta.url));
const scratch = /work = `\$\{root\}(\.prefix-red)\/`/;

async function scripts(dir) {
  const found = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...await scripts(path));
    else if (entry.name.endsWith('.mjs')) found.push(path);
  }
  return found;
}

test('the scratch dir prefix-red-msgr-27-10.mjs exports its base tree into is gitignored, so a crashed run is never committed', async () => {
  const text = await readFile(join(root, 'test/fixtures/tokens/prefix-red-msgr-27-10.mjs'), 'utf8');
  const name = text.match(scratch)?.[1];
  assert.equal(name, '.prefix-red', 'the script names its scratch dir as ./.prefix-red/');
  const lines = (await readFile(join(root, '.gitignore'), 'utf8')).split('\n').map((line) => line.trim());
  assert.ok(lines.includes(`${name}/`), '.gitignore lists the prefix-red scratch dir, so a crashed run is never committed');
});

test('every fixture script that builds ${root}.prefix-red/ shares that one ignored name', async () => {
  const users = [];
  for (const file of await scripts(join(root, 'test/fixtures'))) {
    if (/\$\{root\}\.prefix-red\//.test(await readFile(file, 'utf8'))) users.push(file);
  }
  assert.ok(users.length > 0, 'the scan finds the scripts that use the scratch dir');
  const lines = (await readFile(join(root, '.gitignore'), 'utf8')).split('\n').map((line) => line.trim());
  assert.ok(lines.includes('.prefix-red/'), `.gitignore lists .prefix-red/ for ${users.length} scripts`);
});
