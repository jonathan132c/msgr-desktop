// Shared execution helpers for the receipt collectors. Scenarios and receipt schemas stay with each collector.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

export async function storeRecords(instance) {
  const names = (await readdir(join(instance, 'contracts'))).filter((n) => n.endsWith('.yaml')).sort();
  return Promise.all(names.map(async (file) => {
    const text = await readFile(join(instance, 'contracts', file), 'utf8');
    return { file: `contracts/${file}`, key: /^key: (\S+)$/m.exec(text)?.[1] ?? null, sha256: sha256(text) };
  }));
}

/** Copy the whole store before applying ordered candidate overlays; null removes a copied record. */
export async function isolate(instance, dir, candidates) {
  for (const sub of ['impl', 'normalized']) await mkdir(join(dir, sub), { recursive: true });
  for (const file of ['config.json', 'impl/config.json', 'normalized/stories.yaml', 'normalized/dependencies.yaml']) {
    await copyFile(join(instance, file), join(dir, file));
  }
  await cp(join(instance, 'contracts'), join(dir, 'contracts'), { recursive: true });
  for (const [file, text] of candidates) {
    if (text === null) await rm(join(dir, 'contracts', file), { force: true }); else await writeFile(join(dir, 'contracts', file), text);
  }
}

export function run(command, args) {
  const r = spawnSync(command, args, { encoding: 'utf8', timeout: 120000 });
  return { exit: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}
