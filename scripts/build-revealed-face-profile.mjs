import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { localProfileOutput, visionProfileFiles } from '../src/shared/local-vision-profiles.mjs';
import { buildVideoSeekIndex, decodeVideo } from '../src/shared/media.mjs';
import { makeRevealedFaceProfile, observeRevealedHands, REVEALED_FACE_PROFILE_VERSION, REVEALED_FACE_SOURCE_SHA256 } from '../src/phase1/revealed-rows.mjs';

const references = [
  [106000, 'top', 'C C C 5m 6m 7m 7m 2p 3p 4p 1s 1s 3s 8s 9s'],
  [106000, 'bottom', 'P P P 6m 6m 1p 2p 3p 6p 7p 8p 5s 6s N N N 4s'],
  [194000, 'top', '3m 4m 5m 2p 3p 4p 7p 7p 2s 3s 3s 4s 4s 6s 7s 8s 5s'],
  [194000, 'bottom', 'E E E 4m 5m 4p 5p 6p 6p 3s 3s 5s 6s 6s C C'],
];

async function verifySource(source) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(source)) digest.update(chunk);
  if (digest.digest('hex') !== REVEALED_FACE_SOURCE_SHA256) {
    throw new Error('This recording does not match the source of the reveal face annotations.');
  }
}

async function readAnnotations(source) {
  // Both helpers use the shared native FFmpeg decoder and executable resolver.
  const seekIndex = await buildVideoSeekIndex(source);
  const rows = [];
  for (const atMs of new Set(references.map(([time]) => time))) {
    let decoded = false;
    for await (const frame of decodeVideo(source, { startMs: atMs, maxFrames: 1, seekIndex })) {
      if (frame.width !== 1150 || frame.height !== 720) throw new Error('Unexpected reveal calibration dimensions.');
      decoded = true;
      const reveal = observeRevealedHands(frame, { readLabels: false });
      if (!reveal) throw new Error(`Reference layout not found at ${atMs} ms.`);
      for (const [, position, labels] of references.filter(([time]) => time === atMs)) {
        const faces = reveal.seats.find(seat => seat.position === position).rows.flatMap(row => row.faces);
        const expected = labels.split(' ');
        if (expected.length !== faces.length) throw new Error(`Reference slot count changed at ${atMs} ms (${position}).`);
        for (const [i, tile] of expected.entries()) {
          const mask = makeRevealedFaceProfile(frame, position, faces[i].bounds);
          if (!mask) throw new Error(`Could not encode the reference face at ${atMs} ms (${position}/${i}).`);
          rows.push({ tile, mask });
        }
      }
    }
    if (!decoded) throw new Error(`Could not decode the reveal reference at ${atMs} ms.`);
  }
  return rows;
}

async function writeProfile(rows) {
  const target = localProfileOutput(visionProfileFiles.revealedFaces);
  const directory = new URL('./', target);
  const temporary = new URL(`revealed-face-profile-${randomUUID()}.json`, directory);
  const profile = { version: REVEALED_FACE_PROFILE_VERSION, sourceSha256: REVEALED_FACE_SOURCE_SHA256, rows };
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
  if (!source) throw new Error('Usage: node build-revealed-face-profile.mjs <annotated recording>');
  await verifySource(source);
  const rows = await readAnnotations(source);
  await writeProfile(rows);
  console.log(`Built ${rows.length} recorded reveal face descriptors.`);
}

main(process.argv[2]).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
