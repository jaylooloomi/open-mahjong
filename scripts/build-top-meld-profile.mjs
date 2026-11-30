import { isCliEntry } from '../src/shared/cli-entry.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { localProfileOutput, visionProfileFiles } from '../src/shared/local-vision-profiles.mjs';
import { buildVideoSeekIndex, decodeVideo } from '../src/shared/media.mjs';
import { describeTopMeldFace, TOP_MELD_PROFILE_VERSION, TOP_MELD_SOURCE_SHA256 } from '../src/phase1/top-meld-faces.mjs';

const fixtureUrl = new URL('../fixtures/top-meld-faces.json', import.meta.url);
const profileUrl = localProfileOutput(visionProfileFiles.topMeldFaces);

export async function readTopMeldFixture() {
  const fixture = JSON.parse(await readFile(fixtureUrl, 'utf8'));
  if (fixture.sourceSha256 !== TOP_MELD_SOURCE_SHA256) throw new Error('Top meld fixture source is unsupported.');
  const trainingTimes = new Set(fixture.calibration.map(([seconds]) => seconds));
  if (fixture.holdout.some(([seconds]) => trainingTimes.has(seconds))) {
    throw new Error('Top meld calibration and holdout frames must be disjoint.');
  }
  return fixture;
}

export async function sourceSha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export function topMeldView({ data, width, height }, offsetY = 0) {
  const scale = width / 1150;
  if (width < 1150 || height + 1 < offsetY + 720 * scale) throw new Error('Unexpected top meld reference dimensions.');
  return {
    pixel(x, y, fn) {
      const index = (Math.round(y * scale + offsetY) * width + Math.round(x * scale)) * 3;
      return fn(data[index], data[index + 1], data[index + 2]);
    },
    bounds(x, y, w, h) {
      return [Math.round(x * scale), Math.round(y * scale + offsetY), Math.round(w * scale), Math.round(h * scale)];
    },
  };
}

export async function readTopMeldSample(source, seekIndex, seconds) {
  const startMs = seconds * 1000;
  for await (const frame of decodeVideo(source, { seekIndex, startMs, endMs: startMs + 100, maxFrames: 1 })) {
    if (frame.width !== 1150 || frame.height !== 720) throw new Error('Unexpected top meld video dimensions.');
    return { view: topMeldView(frame), frameIndex: frame.frameIndex, timeMs: frame.timeMs };
  }
  throw new Error(`Cannot decode the top meld reference at ${seconds}s.`);
}

export async function buildTopMeldProfile(source, fixture) {
  fixture ??= await readTopMeldFixture();
  if (await sourceSha256(source) !== fixture.sourceSha256) {
    throw new Error('This recording does not match the top meld annotations.');
  }
  const seekIndex = await buildVideoSeekIndex(source);
  const rows = [];
  let currentTime = null;
  let sample;
  for (const [seconds, groupIndex, labels] of fixture.calibration) {
    if (seconds !== currentTime) {
      sample = await readTopMeldSample(source, seekIndex, seconds);
      currentTime = seconds;
    }
    for (const [slot, label] of labels.entries()) {
      const signature = describeTopMeldFace(sample.view, groupIndex, slot);
      if (signature) rows.push({ label, signature });
    }
  }
  if (!rows.length) throw new Error('No usable top meld calibration faces were located.');
  return { version: TOP_MELD_PROFILE_VERSION, sourceSha256: TOP_MELD_SOURCE_SHA256, rows };
}

export async function writeTopMeldProfile(profile) {
  const directory = new URL('./', profileUrl);
  const temporary = new URL(`top-meld-profile-${randomUUID()}.json`, directory);
  await mkdir(directory, { recursive: true });
  try {
    await writeFile(temporary, JSON.stringify(profile) + '\n', { flag: 'wx' });
    await rename(temporary, profileUrl);
  } finally {
    await unlink(temporary).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
}

async function main() {
  const source = process.argv[2];
  if (!source) throw new Error('Usage: node build-top-meld-profile.mjs <annotated recording>');
  const profile = await buildTopMeldProfile(source);
  await writeTopMeldProfile(profile);
  console.log(`Built ${profile.rows.length} top meld face annotations for ${new Set(profile.rows.map(({ label }) => label)).size} glyphs.`);
}

export async function runCli() {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

if (isCliEntry(import.meta.url)) await runCli();
