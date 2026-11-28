import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SIDE_MELD_SOURCE_SHA256 } from './side-meld-faces.mjs';

async function exists(url) {
  try {
    await access(url);
    return true;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return false;
  }
}

function build(name, source) {
  const script = fileURLToPath(new URL('./' + name, import.meta.url));
  const outcome = spawnSync(process.execPath, [script, source], { encoding: 'utf8', windowsHide: true });
  if (outcome.status !== 0) throw new Error(outcome.error?.message ?? (outcome.stderr?.trim() || 'Cannot prepare a visual profile.'));
}

async function sourceHash(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export async function prepareLocalProfiles(source) {
  const main = new URL('./vision-templates.local.json', import.meta.url);
  const side = new URL('./side-face-profile.local.json', import.meta.url);
  if (!(await exists(main))) build('build-vision-profile.mjs', source);
  if (!(await exists(side)) && await sourceHash(source) === SIDE_MELD_SOURCE_SHA256) {
    build('build-side-meld-profile.mjs', source);
  }
  return { base: await exists(main), sideMeldFaces: await exists(side) };
}
