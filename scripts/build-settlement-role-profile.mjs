import { isCliEntry } from '../src/shared/cli-entry.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { buildVideoSeekIndex, decodeVideo } from '../src/shared/media.mjs';
import { createSettlementRoleProfile, SETTLEMENT_ROLE_SOURCE_SHA256, settlementRoleProfileUrl } from '../src/phase1/settlement-roles.mjs';

export async function readSettlementRoleFixture() {
  const url = new URL('../fixtures/settlement-roles.json', import.meta.url);
  const fixture = JSON.parse(await readFile(url, 'utf8'));
  const development = new Set(fixture.development.map(([seconds]) => seconds));
  if (fixture.sourceSha256 !== SETTLEMENT_ROLE_SOURCE_SHA256 ||
      fixture.holdout.some(([seconds]) => development.has(seconds))) {
    throw new Error('Settlement badge reference must match its source and separate development from holdout.');
  }
  return fixture;
}

export async function locateSettlementRoleSource(source) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(source)) hash.update(chunk);
  if (hash.digest('hex') !== SETTLEMENT_ROLE_SOURCE_SHA256) {
    throw new Error('This recording does not match the settlement badge reference.');
  }
  return buildVideoSeekIndex(source);
}

export async function readSettlementRoleFrame(source, seekIndex, seconds) {
  const startMs = seconds * 1000;
  for await (const frame of decodeVideo(source, { seekIndex, startMs, endMs: startMs + 100, maxFrames: 1 })) {
    if (frame.width !== 1150 || frame.height !== 720) throw new Error('Unexpected settlement reference frame size.');
    return frame;
  }
  throw new Error(`Could not locate settlement badge reference at ${seconds}s.`);
}

export async function buildSettlementRoleProfile(source, { fixture, seekIndex } = {}) {
  fixture ??= await readSettlementRoleFixture();
  seekIndex ??= await locateSettlementRoleSource(source);
  const development = [];
  for (const [seconds, expected] of fixture.development) {
    development.push({ frame: await readSettlementRoleFrame(source, seekIndex, seconds), expected });
  }
  return createSettlementRoleProfile(development);
}

export async function writeSettlementRoleProfile(profile) {
  const folder = new URL('../.tmp/', import.meta.url);
  const temporary = new URL(`settlement-roles-${randomUUID()}.json`, folder);
  await mkdir(folder, { recursive: true });
  try {
    await writeFile(temporary, JSON.stringify(profile) + '\n', { flag: 'wx' });
    await rename(temporary, settlementRoleProfileUrl);
  } finally {
    await unlink(temporary).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
}

async function main() {
  const source = process.argv[2];
  if (!source) throw new Error('Usage: node build-settlement-role-profile.mjs <annotated recording>');
  await writeSettlementRoleProfile(await buildSettlementRoleProfile(source));
  console.log('Prepared 12 locally stored settlement badge templates.');
}

export async function runCli() {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

if (isCliEntry(import.meta.url)) await runCli();
