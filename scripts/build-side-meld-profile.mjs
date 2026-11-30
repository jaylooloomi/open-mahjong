import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { localProfileOutput, visionProfileFiles } from '../src/shared/local-vision-profiles.mjs';
import { buildVideoSeekIndex, decodeVideo } from '../src/shared/media.mjs';
import { makeSideFaceProfile, SIDE_MELD_PROFILE_VERSION, SIDE_MELD_SOURCE_SHA256 } from '../src/phase1/side-meld-faces.mjs';

const annotations = [
  [95000, null, ['S', 'S', 'S']],
  [446000, ['2m', '1m', '3m'], ['1p', '1p', '1p']],
  [1090000, ['8m', '8m', '8m'], ['9m', '9m', '9m']],
  [1700000, ['N', 'N', 'N'], ['6m', '8m', '7m']],
  [2200000, ['9p', '9p', '9p'], ['4m', '4m', '4m']],
  [2900000, ['2p', '2p', '2p'], ['N', 'N', 'N']],
  [3830000, ['P', 'P', 'P'], null],
];

async function verifySource(source) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(source)) digest.update(chunk);
  if (digest.digest('hex') !== SIDE_MELD_SOURCE_SHA256) {
    throw new Error('This recording does not match the source of the side meld face annotations.');
  }
}

async function readAnnotations(source) {
  // These shared media helpers resolve FFmpeg and FFprobe via mediaToolPath.
  const seekIndex = await buildVideoSeekIndex(source);
  const rows = [];
  for (const [startMs, left, right] of annotations) {
    let decoded = false;
    for await (const image of decodeVideo(source, { startMs, maxFrames: 1, seekIndex })) {
      if (image.width !== 1150 || image.height !== 720) throw new Error('Unexpected side meld calibration dimensions.');
      decoded = true;
      const pixel = (x, y, fn) => {
        const index = (Math.round(y) * image.width + Math.round(x)) * 3;
        return fn(image.data[index], image.data[index + 1], image.data[index + 2]);
      };
      for (const [position, labels] of [['left', left], ['right', right]]) {
        for (const [slot, label] of (labels ?? []).entries()) {
          const mask = makeSideFaceProfile({ pixel }, position, slot);
          rows.push({ position, slot, label, mask });
        }
      }
    }
    if (!decoded) throw new Error(`Could not decode the side meld reference at ${startMs} ms.`);
  }
  return rows;
}

async function writeProfile(rows) {
  const target = localProfileOutput(visionProfileFiles.sideMeldFaces);
  const directory = new URL('./', target);
  const temporary = new URL(`side-face-profile-${randomUUID()}.json`, directory);
  const profile = { version: SIDE_MELD_PROFILE_VERSION, sourceSha256: SIDE_MELD_SOURCE_SHA256, rows };
  await mkdir(directory, { recursive: true });
  try {
    await writeFile(temporary, JSON.stringify(profile) + '\n', { flag: 'wx' });
    await rename(temporary, target);
  } finally {
    await unlink(temporary).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
}

async function main(source) {
  if (!source) throw new Error('Usage: node build-side-meld-profile.mjs <annotated recording>');
  await verifySource(source);
  const rows = await readAnnotations(source);
  await writeProfile(rows);
  console.log(`Built ${rows.length} side meld face annotations for ${new Set(rows.map(row => row.label)).size} glyphs.`);
}

main(process.argv[2]).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
