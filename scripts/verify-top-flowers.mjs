import { isCliEntry } from '../src/shared/cli-entry.mjs';
import { readFile } from 'node:fs/promises';
import { openTopFlowerFixture, readExactTopFlowerFrame } from './build-top-flower-profile.mjs';
import { readSnapshotDocument, snapshotAtAnchor } from '../src/phase1/read-snapshots.mjs';
import { observeTopFlowers } from '../src/phase1/top-flowers.mjs';

function inFrame(bounds, { width, height }) {
  if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isSafeInteger)) return false;
  const [x, y, w, h] = bounds;
  return x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= width && y + h <= height;
}

function newCounts() {
  return { positiveFrames: 0, correctCounts: 0, knownFaces: 0, correctFaces: 0,
    unknownFaces: 0, wrongFaces: 0, distractors: 0, rejectedDistractors: 0 };
}

function allMatched(counts) {
  return counts.correctCounts === counts.positiveFrames && counts.correctFaces === counts.knownFaces &&
    counts.rejectedDistractors === counts.distractors;
}

function positive(anchor, frame, seen, counts, sourceSlots) {
  const expected = anchor.flowers;
  const slotsMatch = Array.isArray(seen?.slots) && seen.slots.length === expected.length &&
    seen.slots.every((slot, i) => slot?.slot === i && inFrame(slot.bounds, frame) &&
      slot.tile === seen.flowers?.[i] && (sourceSlots === undefined ||
        slot.bounds.every((value, axis) => value === sourceSlots?.[i]?.bounds?.[axis])));
  const countMatch = seen?.visibleCount === expected.length && seen.flowerDisplay === true &&
    Array.isArray(seen.flowers) && seen.flowers.length === expected.length && slotsMatch;
  counts.positiveFrames++;
  if (countMatch) counts.correctCounts++;
  const labels = expected.map((flower, i) => {
    const observed = seen?.flowers?.[i] ?? null;
    const status = observed === null ? 'unknown' : observed === flower ? 'correct' : 'wrong';
    counts.knownFaces++;
    if (status === 'correct') counts.correctFaces++;
    if (status === 'unknown') counts.unknownFaces++;
    if (status === 'wrong') counts.wrongFaces++;
    return { slot: i, expected: flower, observed, status };
  });
  return { observedCount: seen?.visibleCount ?? null, countMatch, slotsMatch, labels };
}

function distractor(anchor, frame, seen, counts) {
  const empty = Array.isArray(anchor.flowers);
  const slots = seen?.slots;
  const rejected = empty
    ? seen?.visibleCount === 0 && seen.flowerDisplay === false && Array.isArray(seen.flowers) &&
      seen.flowers.length === 0 && (slots == null || (Array.isArray(slots) && slots.length === 0))
    : seen?.visibleCount === null && seen.flowers === null && seen.flowerDisplay !== false &&
      (slots == null || (Array.isArray(slots) && slots.every(slot => slot?.tile === null && inFrame(slot.bounds, frame))));
  counts.distractors++;
  if (rejected) counts.rejectedDistractors++;
  return { observedCount: seen?.visibleCount ?? null, rejected };
}

function exportedAt(document, anchor, checks) {
  const snapshot = snapshotAtAnchor(document.snapshots, anchor.frameIndex, anchor.timeMs);
  if (!snapshot) checks.missingLocators++;
  const seat = snapshot?.state.seats.find(value => value.position === 'top');
  const seen = seat && {
    visibleCount: seat.visibleFlowerCount ?? null,
    flowerDisplay: seat.flowerDisplay ?? null,
    flowers: seat.flowers,
    slots: seat.flowerSlots,
  };
  return {
    seen,
    locator: { heldFrom: snapshot?.source ?? null,
      coverage: !snapshot ? 'missing' : snapshot.source.frameIndex === anchor.frameIndex ? 'exact' : 'held-state' },
  };
}

export async function verifyTopFlowers(video, document) {
  const { fixture, seekIndex } = await openTopFlowerFixture(video);
  const input = document == null ? null : readSnapshotDocument(document);
  if (input && (input.source.kind !== 'video' || input.source.sha256 !== fixture.sourceSha256)) {
    throw new Error('Top flower holdout does not belong to these video snapshots.');
  }
  const results = [];
  const counts = newCounts();
  const exported = input ? { counts: newCounts(), missingLocators: 0 } : null;
  for (const anchor of fixture.holdout) {
    const frame = await readExactTopFlowerFrame(video, seekIndex, anchor);
    const seen = observeTopFlowers(frame);
    const result = { ...anchor, ...positive(anchor, frame, seen, counts) };
    if (exported) {
      const stored = exportedAt(input, anchor, exported);
      result.exported = { ...stored.locator,
        ...positive(anchor, frame, stored.seen, exported.counts, seen?.slots ?? null) };
    }
    results.push(result);
  }
  for (const anchor of fixture.distractors) {
    const frame = await readExactTopFlowerFrame(video, seekIndex, anchor);
    const seen = observeTopFlowers(frame);
    const result = { ...anchor, ...distractor(anchor, frame, seen, counts) };
    if (exported) {
      const stored = exportedAt(input, anchor, exported);
      result.exported = { ...stored.locator, ...distractor(anchor, frame, stored.seen, exported.counts) };
    }
    results.push(result);
  }
  if (exported) exported.passed = exported.missingLocators === 0 && allMatched(exported.counts);
  return {
    sourceSha256: fixture.sourceSha256,
    scope: 'Native top-seat table geometry. Counts of one, two, or three and visible flower labels were compared with manually labeled held-out rounds.',
    counts, results, exported,
    passed: allMatched(counts) && (exported?.passed ?? true),
  };
}

async function main() {
  const [, , video, snapshots] = process.argv;
  if (!video) throw new Error('Usage: node verify-top-flowers.mjs <local-source-video> [video-snapshots.json]');
  const report = await verifyTopFlowers(video, snapshots ? await readFile(snapshots, 'utf8') : undefined);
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
