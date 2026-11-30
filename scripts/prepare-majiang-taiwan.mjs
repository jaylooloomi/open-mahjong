import { realpath, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry } from '../src/shared/cli-entry.mjs';

export const majiangTaiwanGameDirectory = resolve(fileURLToPath(new URL('../simulator/majiang-taiwan/', import.meta.url)));

/** Locate the practice table shipped with Open Mahjong. */
export async function prepareMajiangTaiwan() {
  const root = await realpath(majiangTaiwanGameDirectory);
  const index = await stat(resolve(root, 'index.html'));
  if (!index.isFile()) throw new Error('The bundled majiang-taiwan checkout must contain index.html.');
  return root;
}

if (isCliEntry(import.meta.url)) {
  console.log(await prepareMajiangTaiwan());
}
