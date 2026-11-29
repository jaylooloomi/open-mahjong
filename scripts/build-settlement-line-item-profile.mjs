import { isCliEntry } from '../src/shared/cli-entry.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { buildVideoSeekIndex, decodeVideo } from '../src/shared/media.mjs';
import { createSettlementLineItemProfile, SETTLEMENT_LINE_ITEM_SOURCE_SHA256, settlementLineItemProfileUrl } from '../src/phase1/settlement-line-items.mjs';

export async function readSettlementLineItemFixture() {
  const url = new URL('../fixtures/settlement-line-items.json', import.meta.url);
  const fixture = JSON.parse(await readFile(url, 'utf8'));
  const development = new Set(fixture.development.map(([seconds]) => seconds));
  if (fixture.sourceSha256 !== SETTLEMENT_LINE_ITEM_SOURCE_SHA256 ||
      fixture.holdout.some(([seconds]) => development.has(seconds))) {
    throw new Error('Settlement line-item reference must match its source and separate development from holdout.');
  }
  return fixture;
}

export async function locateSettlementLineItemSource(source) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(source)) hash.update(chunk);
  if (hash.digest('hex') !== SETTLEMENT_LINE_ITEM_SOURCE_SHA256) {
    throw new Error('This recording does not match the settlement line-item reference.');
  }
  return buildVideoSeekIndex(source);
}

export async function readSettlementLineItemFrame(source, seekIndex, seconds) {
  const startMs = seconds * 1000;
  for await (const frame of decodeVideo(source, { seekIndex, startMs, endMs: startMs + 100, maxFrames: 1 })) {
    if (frame.width !== 1150 || frame.height !== 720) throw new Error('Unexpected settlement line-item reference frame size.');
    return frame;
  }
  throw new Error(`Could not locate settlement line-item reference at ${seconds}s.`);
}

export async function buildSettlementLineItemProfile(source, { fixture, seekIndex } = {}) {
  fixture ??= await readSettlementLineItemFixture();
  seekIndex ??= await locateSettlementLineItemSource(source);
  const references = [];
  for (const [seconds, expected] of fixture.development) {
    references.push({ frame: await readSettlementLineItemFrame(source, seekIndex, seconds), expected });
  }
  return createSettlementLineItemProfile(references);
}

export async function writeSettlementLineItemProfile(profile) {
  const folder = new URL('../.tmp/', import.meta.url);
  const temporary = new URL(`settlement-line-items-${randomUUID()}.json`, folder);
  await mkdir(folder, { recursive: true });
  try {
    await writeFile(temporary, JSON.stringify(profile) + '\n', { flag: 'wx' });
    await rename(temporary, settlementLineItemProfileUrl);
  } finally {
    await unlink(temporary).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
}

async function main() {
  const source = process.argv[2];
  if (!source) throw new Error('Usage: node build-settlement-line-item-profile.mjs <annotated recording>');
  const profile = await buildSettlementLineItemProfile(source);
  await writeSettlementLineItemProfile(profile);
  console.log(`Prepared local masks for ${Object.keys(profile.labels).length} line-item labels and ${Object.keys(profile.numbers).length} printed counts.`);
}

export async function runCli() {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

if (isCliEntry(import.meta.url)) await runCli();
