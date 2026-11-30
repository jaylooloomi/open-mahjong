import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { localProfileOutput, visionProfileFiles } from '../src/shared/local-vision-profiles.mjs';
import { buildVideoSeekIndex, decodeVideo } from '../src/shared/media.mjs';
import { createSettlementProfile, SETTLEMENT_PROFILE_SOURCE_SHA256 } from '../src/phase1/settlement-display.mjs';

const development = [
  [6180, 103498.51786103062, ['2,975', '2,975', '4']],
  [11401, 190936.34338731554, ['1,105', '1,105', '4']],
  [18015, 301703.20376480045, ['2,805', '2,805', '3']],
  [23670, 396409.3718075396, ['935', '935', '3']],
  [30257, 506724.0541943695, ['765', '765', '2']],
  [35665, 597293.6309892649, ['595', '595', '1']],
  [51536, 863090.5528294619, ['2,975', '2,975', '4']],
  [56397, 944499.338480347, ['3,658', '3,658', '6']],
  [109750, 1838019.7953475907, ['1,105', '1,105', '4']],
  [134559, 2253504.379427576, ['3,825', '3,825', '7']],
];

async function originalHash(path) {
  const hash = createHash('sha256');
  for await (const part of createReadStream(path)) hash.update(part);
  return hash.digest('hex');
}

async function main() {
  const [, , video, customOutput] = process.argv;
  if (!video) throw new Error('Usage: node build-settlement-display-profile.mjs <local-source-video> [output-profile]');
  assert.equal(await originalHash(video), SETTLEMENT_PROFILE_SOURCE_SHA256,
    'Settlement development anchors do not belong to this recording.');
  const seekIndex = await buildVideoSeekIndex(video);
  const frames = [];
  for (const [frameIndex, timeMs, expected] of development) {
    let observed;
    for await (const frame of decodeVideo(video, { seekIndex, startMs: timeMs - 0.01, endMs: timeMs + 0.01 })) {
      if (frame.frameIndex === frameIndex && Math.abs(frame.timeMs - timeMs) < 0.01) {
        observed = frame;
        break;
      }
    }
    assert(observed, 'Could not verify settlement development frame: ' + frameIndex);
    frames.push({ frame: observed, expected });
  }
  const profile = createSettlementProfile(frames);
  const defaultTarget = localProfileOutput(visionProfileFiles.settlementDisplay);
  const output = customOutput ?? fileURLToPath(defaultTarget);
  if (customOutput === undefined) await mkdir(new URL('./', defaultTarget), { recursive: true });
  await writeFile(output, JSON.stringify(profile) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ output, displayedFields: 3, developmentFrames: frames.length }));
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
