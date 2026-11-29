import { isCliEntry } from '../src/shared/cli-entry.mjs';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { sourceSha256 } from './build-top-meld-profile.mjs';
import { buildVideoSeekIndex, decodeVideo } from '../src/shared/media.mjs';
import {
  makeLeftSecondMeldProfile, leftSecondMeldProfilePath, LEFT_SECOND_MELD_PROFILE, LEFT_SECOND_MELD_SOURCE_SHA256,
} from '../src/phase1/left-second-meld.mjs';

const fixtureUrl = new URL('../fixtures/left-second-meld.json', import.meta.url);

export async function readLeftSecondMeldFixture() {
  const fixture = JSON.parse(await readFile(fixtureUrl, 'utf8'));
  if (fixture.sourceSha256 !== LEFT_SECOND_MELD_SOURCE_SHA256) {
    throw new Error('Left second meld fixture source is unsupported.');
  }
  const calibrationRounds = new Set(fixture.development.map(row => row.round));
  if (fixture.holdout.some(row => calibrationRounds.has(row.round))) {
    throw new Error('Left second meld calibration and holdout must use distinct round events.');
  }
  return fixture;
}

export async function openLeftSecondMeldSource(source, fixture) {
  if (await sourceSha256(source) !== fixture.sourceSha256) {
    throw new Error('This recording does not match the left second meld annotations.');
  }
  return buildVideoSeekIndex(source);
}

export async function readLeftSecondMeldFrame(source, seekIndex, reference) {
  // Fixture times may be rounded to the nearest microsecond. Stay on the
  // intended side of that boundary, then confirm the exact source ordinal.
  const startMs = Math.max(0, reference.timeMs - 0.001);
  for await (const image of decodeVideo(source, { seekIndex, startMs, maxFrames: 1 })) {
    if (image.frameIndex !== reference.frameIndex) {
      throw new Error(`Left second meld frame at ${reference.timeMs} ms has ordinal ${image.frameIndex}.`);
    }
    return image;
  }
  throw new Error(`Could not decode left second meld frame ${reference.frameIndex}.`);
}

export async function buildLeftSecondMeldProfile(source) {
  const fixture = await readLeftSecondMeldFixture();
  const seekIndex = await openLeftSecondMeldSource(source, fixture);
  const rows = [];
  for (const reference of fixture.development) {
    const image = await readLeftSecondMeldFrame(source, seekIndex, reference);
    const masks = makeLeftSecondMeldProfile(image);
    if (!masks || masks.some(mask => mask === null)) {
      throw new Error(`Reference frame ${image.frameIndex} lacks the annotated visible faces.`);
    }
    for (const [slot, label] of reference.faces.entries()) rows.push({ slot, label, mask: masks[slot] });
  }
  const profile = { version: LEFT_SECOND_MELD_PROFILE, sourceSha256: fixture.sourceSha256, rows };
  const directory = new URL('../', leftSecondMeldProfilePath);
  await mkdir(directory, { recursive: true });
  const temporary = new URL(`left-second-meld-${randomUUID()}.json`, directory);
  try {
    await writeFile(temporary, JSON.stringify(profile) + '\n', { flag: 'wx' });
    await rename(temporary, leftSecondMeldProfilePath);
  } finally {
    try {
      await unlink(temporary);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return profile;
}

export async function runCli() {
  try {
    if (!process.argv[2]) throw new Error('Usage: node build-left-second-meld-profile.mjs <annotated recording>');
    const profile = await buildLeftSecondMeldProfile(process.argv[2]);
    console.log(`Built ${profile.rows.length} left second meld face annotations.`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

if (isCliEntry(import.meta.url)) await runCli();
