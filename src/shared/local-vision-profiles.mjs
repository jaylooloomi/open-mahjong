import { lstatSync } from 'node:fs';

const projectDirectory = new URL('../../', import.meta.url);
export const visionProfileFiles = Object.freeze({
  templates: 'vision-templates.local.json',
  sideMeldFaces: 'side-face-profile.local.json',
  topMeldFaces: 'top-meld-profile.local.json',
  settlementDisplay: 'settlement-display-profile.local.json',
  revealedFaces: 'revealed-face-profile.local.json',
});
const knownFiles = new Set(Object.values(visionProfileFiles));

export function localProfileOutput(file, root = projectDirectory) {
  if (!knownFiles.has(file)) throw new Error(`Unknown local vision profile: ${file}`);
  return new URL('.tmp/profiles/' + file, root);
}

function exists(path) {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return false;
  }
}

export function localProfileInput(file, root = projectDirectory) {
  const current = localProfileOutput(file, root);
  if (exists(current)) return current;
  const legacy = new URL(file, root);
  return exists(legacy) ? legacy : current;
}
