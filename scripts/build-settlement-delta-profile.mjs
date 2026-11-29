import { isCliEntry } from '../src/shared/cli-entry.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { buildVideoSeekIndex, decodeVideo } from '../src/shared/media.mjs';
import { createSettlementDeltaProfile, SETTLEMENT_DELTA_SOURCE_SHA256, settlementDeltaProfileUrl } from '../src/phase1/settlement-deltas.mjs';

export async function readSettlementDeltaFixture() {
  const url = new URL('../fixtures/settlement-deltas.json', import.meta.url);
  const fixture = JSON.parse(await readFile(url, 'utf8'));
  const development = new Set(fixture.development.map(([seconds]) => seconds));
  if (fixture.sourceSha256 !== SETTLEMENT_DELTA_SOURCE_SHA256 ||
      fixture.holdout.some(([seconds]) => development.has(seconds))) {
    throw new Error('Settlement delta reference must match its source and separate development from holdout.');
  }
  return fixture;
}

export async function locateSettlementDeltaSource(source) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(source)) hash.update(chunk);
  if (hash.digest('hex') !== SETTLEMENT_DELTA_SOURCE_SHA256) {
    throw new Error('This recording does not match the settlement delta reference.');
  }
  return buildVideoSeekIndex(source);
}

export async function readSettlementDeltaFrame(source, seekIndex, seconds) {
  const startMs = seconds * 1000;
  for await (const frame of decodeVideo(source, { seekIndex, startMs, endMs: startMs + 100, maxFrames: 1 })) {
    if (frame.width !== 1150 || frame.height !== 720) throw new Error('Unexpected settlement delta reference frame size.');
    return frame;
  }
  throw new Error(`Could not locate settlement delta reference at ${seconds}s.`);
}

export async function buildSettlementDeltaProfile(source, { fixture, seekIndex } = {}) {
  fixture ??= await readSettlementDeltaFixture();
  seekIndex ??= await locateSettlementDeltaSource(source);
  const development = [];
  for (const [seconds, expected] of fixture.development) {
    development.push({ frame: await readSettlementDeltaFrame(source, seekIndex, seconds), expected });
  }
  return createSettlementDeltaProfile(development);
}

export async function writeSettlementDeltaProfile(profile) {
  const folder = new URL('../.tmp/', import.meta.url);
  const temporary = new URL(`settlement-deltas-${randomUUID()}.json`, folder);
  await mkdir(folder, { recursive: true });
  try {
    await writeFile(temporary, JSON.stringify(profile) + '\n', { flag: 'wx' });
    await rename(temporary, settlementDeltaProfileUrl);
  } finally {
    await unlink(temporary).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
}

async function main() {
  const source = process.argv[2];
  if (!source) throw new Error('Usage: node build-settlement-delta-profile.mjs <annotated recording>');
  const profile = await buildSettlementDeltaProfile(source);
  await writeSettlementDeltaProfile(profile);
  console.log(`Prepared ${Object.values(profile.digits).reduce((sum, masks) => sum + masks.length, 0)} local settlement digit templates.`);
}

export async function runCli() {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

if (isCliEntry(import.meta.url)) await runCli();
