import { isCliEntry } from '../src/shared/cli-entry.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { buildVideoSeekIndex, decodeVideo } from '../src/shared/media.mjs';
import { readSnapshotDocument, snapshotAtAnchor } from '../src/phase1/read-snapshots.mjs';
import { observeRightFlowers } from '../src/phase1/right-flowers.mjs';

async function sha256(path) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  return hash.digest('hex');
}

async function sourceFrame(video, seekIndex, { frameIndex, timeMs }) {
  for await (const frame of decodeVideo(video, { seekIndex, startMs: timeMs - 0.01, endMs: timeMs + 0.01 })) {
    if (frame.frameIndex === frameIndex && Math.abs(frame.timeMs - timeMs) < 0.01) return frame;
  }
  throw new Error('Could not verify the right flower source frame: ' + frameIndex);
}

function inFrame(bounds, { width, height }) {
  if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isSafeInteger)) return false;
  const [x, y, w, h] = bounds;
  return x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= width && y + h <= height;
}

function compare(anchor, frame, observed, sourceSlots) {
  const count = anchor.count;
  const slots = observed?.slots;
  const noSlots = slots == null || (Array.isArray(slots) && slots.length === 0);
  const countMatch = observed?.visibleCount === count;
  const presenceMatch = observed?.flowerDisplay === (count === null ? null : count > 0);
  const listMatch = count === null ? observed?.flowers === null
    : Array.isArray(observed?.flowers) && observed.flowers.length === count && observed.flowers.every(tile => tile === null);
  const geometryMatch = !count ? noSlots
    : Array.isArray(slots) && slots.length === count && slots.every((slot, i) =>
      slot?.slot === i && slot.tile === null && inFrame(slot.bounds, frame) &&
      (sourceSlots === undefined || slot.bounds.every((value, j) => value === sourceSlots?.[i]?.bounds?.[j])));
  return {
    observedCount: observed?.visibleCount ?? null, countMatch, presenceMatch, listMatch, geometryMatch,
    passed: countMatch && presenceMatch && listMatch && geometryMatch,
  };
}

function exportedAt(document, anchor) {
  const snapshot = snapshotAtAnchor(document.snapshots, anchor.frameIndex, anchor.timeMs);
  const seat = snapshot?.state.seats[3];
  const seen = seat?.position === 'right' ? {
    visibleCount: seat.visibleFlowerCount ?? null,
    flowerDisplay: seat.flowerDisplay ?? null,
    flowers: seat.flowers,
    slots: seat.flowerSlots,
  } : null;
  return {
    seen,
    heldFrom: snapshot?.source ?? null,
    coverage: !snapshot ? 'missing' : snapshot.source.frameIndex === anchor.frameIndex ? 'exact' : 'held-state',
  };
}

function newCounts() {
  return { holdout: 0, matchedHoldout: 0, distractors: 0, matchedDistractors: 0 };
}

function countVerdict(counts, split, result) {
  counts[split]++;
  if (result.passed) counts[split === 'holdout' ? 'matchedHoldout' : 'matchedDistractors']++;
}

const allMatched = counts => counts.holdout === counts.matchedHoldout && counts.distractors === counts.matchedDistractors;

export async function verifyRightFlowers(video, document) {
  const fixture = JSON.parse(await readFile(new URL('../fixtures/right-flowers.json', import.meta.url), 'utf8'));
  assert.equal(fixture.schemaVersion, 1, 'Unsupported right flower fixture.');
  assert.equal(fixture.seat, 'right', 'Expected a right-seat flower fixture.');
  const anchors = [fixture.development, fixture.holdout, fixture.distractors];
  assert(anchors.every(split => Array.isArray(split) && split.length && split.every(anchor =>
    Number.isSafeInteger(anchor.frameIndex) && anchor.frameIndex >= 0 && Number.isFinite(anchor.timeMs) &&
    anchor.timeMs >= 0 && (anchor.count === null || (Number.isInteger(anchor.count) && anchor.count >= 0 && anchor.count <= 3)))),
  'Right flower fixture has an invalid locator or count.');
  const locators = anchors.flat().map(anchor => anchor.frameIndex);
  assert.equal(new Set(locators).size, locators.length, 'Right flower fixture has duplicate source frames.');
  const developmentRounds = new Set(fixture.development.map(anchor => anchor.round));
  assert(fixture.holdout.every(anchor => !developmentRounds.has(anchor.round)),
    'Development and holdout rounds must be separate.');
  const input = document == null ? null : readSnapshotDocument(document);
  if (input && (input.source.kind !== 'video' || input.source.sha256 !== fixture.sourceSha256)) {
    throw new Error('Right flower holdout does not belong to these video snapshots.');
  }
  assert.equal(await sha256(video), fixture.sourceSha256, 'Right flower anchors do not belong to this recording.');
  const seekIndex = await buildVideoSeekIndex(video);
  const results = [];
  const counts = newCounts();
  const exported = input ? { counts: newCounts(), missingLocators: 0 } : null;
  for (const split of ['holdout', 'distractors']) {
    for (const anchor of fixture[split]) {
      const frame = await sourceFrame(video, seekIndex, anchor);
      const observed = observeRightFlowers(frame);
      const result = { split, ...anchor, ...compare(anchor, frame, observed) };
      countVerdict(counts, split, result);
      if (exported) {
        const { seen, ...locator } = exportedAt(input, anchor);
        result.exported = { ...locator, ...compare(anchor, frame, seen, observed?.slots ?? null) };
        if (!locator.heldFrom) exported.missingLocators++;
        countVerdict(exported.counts, split, result.exported);
      }
      results.push(result);
    }
  }
  if (exported) exported.passed = exported.missingLocators === 0 && allMatched(exported.counts);
  return {
    sourceSha256: fixture.sourceSha256,
    scope: 'Native right-seat flower geometry. Counts, distinct known-empty and obscured states, and source boxes only. Face labels remain unknown.',
    counts, results, exported,
    passed: allMatched(counts) && (exported?.passed ?? true),
  };
}

async function main() {
  const [, , video, snapshots] = process.argv;
  if (!video) throw new Error('Usage: node verify-right-flowers.mjs <local-source-video> [video-snapshots.json]');
  const report = await verifyRightFlowers(video, snapshots ? await readFile(snapshots, 'utf8') : undefined);
  console.log(JSON.stringify(report, null, 2));
  if (!report.passed) process.exitCode = 1;
}

export async function runCli() {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

if (isCliEntry(import.meta.url)) await runCli();
