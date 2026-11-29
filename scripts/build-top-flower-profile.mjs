import { isCliEntry } from '../src/shared/cli-entry.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildVideoSeekIndex, decodeVideo } from '../src/shared/media.mjs';
import { createTopFlowerProfile, TOP_FLOWER_PROFILE_SOURCE_SHA256, TOP_FLOWER_PROFILE_URL } from '../src/phase1/top-flowers.mjs';

export async function openTopFlowerFixture(video) {
  const fixture = JSON.parse(await readFile(new URL('../fixtures/top-flowers.json', import.meta.url), 'utf8'));
  assert.equal(fixture.schemaVersion, 1, 'Unsupported top flower fixture.');
  assert.equal(fixture.sourceSha256, TOP_FLOWER_PROFILE_SOURCE_SHA256, 'Top flower fixture source differs.');
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(video)) hash.update(bytes);
  assert.equal(hash.digest('hex'), fixture.sourceSha256, 'The top flower anchors do not belong to this recording.');
  const developmentRounds = new Set(fixture.development.map(anchor => anchor.round));
  assert(fixture.holdout.every(anchor => !developmentRounds.has(anchor.round)),
    'Top flower development rounds and holdout rounds must be separate.');
  return { fixture, seekIndex: await buildVideoSeekIndex(video) };
}

export async function readExactTopFlowerFrame(video, seekIndex, { frameIndex, timeMs }) {
  for await (const frame of decodeVideo(video, { seekIndex, startMs: timeMs - 0.01, endMs: timeMs + 0.01 })) {
    if (frame.frameIndex === frameIndex && Math.abs(frame.timeMs - timeMs) < 0.01) return frame;
  }
  throw new Error('Could not verify the top flower source frame: ' + frameIndex);
}

async function main() {
  const [, , video, destination] = process.argv;
  if (!video) throw new Error('Usage: node build-top-flower-profile.mjs <local-source-video> [output-profile]');
  const { fixture, seekIndex } = await openTopFlowerFixture(video);
  const frames = [];
  for (const anchor of fixture.development) {
    frames.push({ frame: await readExactTopFlowerFrame(video, seekIndex, anchor), flowers: anchor.flowers });
  }
  const profile = createTopFlowerProfile(frames);
  const output = destination ?? fileURLToPath(TOP_FLOWER_PROFILE_URL);
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(profile) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ output, labeledFlowers: Object.keys(profile.masks).length, developmentFrames: frames.length }));
}

export async function runCli() {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

if (isCliEntry(import.meta.url)) await runCli();
