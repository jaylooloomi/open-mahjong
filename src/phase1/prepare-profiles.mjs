import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SIDE_MELD_SOURCE_SHA256 } from './side-meld-faces.mjs';
import { localProfileInput, visionProfileFiles } from '../shared/local-vision-profiles.mjs';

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
  const script = fileURLToPath(new URL('../../scripts/' + name, import.meta.url));
  const outcome = spawnSync(process.execPath, [script, source], { encoding: 'utf8', windowsHide: true });
  if (outcome.status !== 0) throw new Error(outcome.error?.message ?? (outcome.stderr?.trim() || 'Cannot prepare a visual profile.'));
}

async function sourceHash(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export async function prepareLocalProfiles(source) {
  const main = localProfileInput(visionProfileFiles.templates);
  const profiles = [
    ['sideMeldFaces', null, 'build-side-meld-profile.mjs'],
    ['topMeldFaces', null, 'build-top-meld-profile.mjs'],
    ['settlementDisplay', null, 'build-settlement-display-profile.mjs'],
    ['topFlowers', './.tmp/top-flower-profile.local.json', 'build-top-flower-profile.mjs'],
    ['settlementRoles', './.tmp/settlement-role-profile.local.json', 'build-settlement-role-profile.mjs'],
    ['rightSecondMeld', './.tmp/right-second-meld-face-profile.json', 'build-right-second-meld-profile.mjs'],
    ['leftSecondMeld', './.tmp/left-second-meld-face-profile.json', 'build-left-second-meld-profile.mjs'],
    ['settlementDeltas', './.tmp/settlement-delta-profile.local.json', 'build-settlement-delta-profile.mjs'],
    ['settlementLineItems', './.tmp/settlement-line-item-profile.local.json', 'build-settlement-line-item-profile.mjs'],
  ];
  const profilePath = ([name, file]) => file ? new URL('../../' + file, import.meta.url) : localProfileInput(visionProfileFiles[name]);
  if (!(await exists(main))) build('build-vision-profile.mjs', source);
  const availability = await Promise.all(profiles.map(profile => exists(profilePath(profile))));
  if (availability.includes(false) && await sourceHash(source) === SIDE_MELD_SOURCE_SHA256) {
    for (const [index, profile] of profiles.entries()) {
      if (availability[index]) continue;
      build(profile[2], source);
      availability[index] = await exists(profilePath(profile));
    }
  }
  return { base: await exists(main), ...Object.fromEntries(profiles.map(([name], index) => [name, availability[index]])) };
}
