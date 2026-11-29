import { readdir } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const extensions = {
  image: new Set(['.png', '.jpg', '.jpeg', '.webp']),
  video: new Set(['.mp4', '.m4v', '.mov', '.mkv', '.webm']),
};

export async function selectLocalMedia({ image, video }, directory = fileURLToPath(new URL('../../doc/', import.meta.url))) {
  const result = { image, video };
  if (image && video) return result;
  let names = [];
  try {
    names = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  for (const kind of ['image', 'video']) {
    if (result[kind]) continue;
    const choices = names.filter(entry => entry.isFile() && extensions[kind].has(extname(entry.name).toLowerCase()));
    if (choices.length !== 1) {
      throw new Error('Provide --' + kind + ' or keep exactly one matching file in the local doc directory (found ' + choices.length + ').');
    }
    result[kind] = resolve(directory, choices[0].name);
  }
  return result;
}
