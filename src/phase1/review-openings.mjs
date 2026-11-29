import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { buildVideoSeekIndex, decodeVideo } from '../shared/media.mjs';
import { readSnapshotDocument } from './read-snapshots.mjs';

const positions = new Set(['bottom', 'left', 'top', 'right']);
const tileCode = /^(?:[1-9][mps]|[ESWNCFP])$/u;

function isLocator(value) {
  return Number.isSafeInteger(value?.frameIndex) && value.frameIndex >= 0 &&
    Number.isFinite(value.timeMs) && value.timeMs >= 0;
}

function validDiscard(discard) {
  return positions.has(discard?.position) && (discard.tile === null ||
    (typeof discard.tile === 'string' && tileCode.test(discard.tile))) &&
    Array.isArray(discard.bounds) && discard.bounds.length === 4 && discard.bounds.every(Number.isSafeInteger) &&
    discard.bounds[0] >= 0 && discard.bounds[1] >= 0 && discard.bounds[2] > 0 && discard.bounds[3] > 0;
}

async function fileHash(path) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  return hash.digest('hex');
}

async function reviewedFrames(video, seekIndex, entry) {
  const frames = new Map();
  for await (const frame of decodeVideo(video, { seekIndex, startMs: Math.max(0, entry.previous.timeMs - 0.01),
    endMs: entry.source.timeMs + 0.01 })) frames.set(frame.frameIndex, frame);
  for (const locator of [entry.previous, entry.source]) {
    const frame = frames.get(locator.frameIndex);
    if (!frame || Math.abs(frame.timeMs - locator.timeMs) >= 0.01) {
      throw new Error('Reviewed opening locator does not match the decoded source: ' + entry.roundId);
    }
  }
  return frames.get(entry.source.frameIndex);
}

function withoutOpeningSignal(signals) {
  const rest = { ...signals };
  delete rest.firstDiscard;
  return Object.keys(rest).length ? rest : null;
}

export async function applyOpeningReview(document, video, review) {
  const input = readSnapshotDocument(document);
  if (input.source.kind !== 'video' || input.revisions.length !== 0 ||
    review?.schemaVersion !== 1 || review.sourceSha256 !== input.source.sha256 ||
    !Array.isArray(review.openings) || review.openings.length === 0) {
    throw new Error('Opening review requires a matching, uncorrected video export and reviewed source locators.');
  }
  if (await fileHash(video) !== input.source.sha256) throw new Error('Opening review video does not match the export source.');
  const snapshots = input.snapshots.slice();
  const corrections = [];
  const newStarts = new Map();
  const seekIndex = await buildVideoSeekIndex(video);
  const { recognizeFrame } = await import('./vision.mjs');
  for (const entry of review.openings) {
    const ordinal = input.rounds.findIndex(round => round.id === entry?.roundId);
    const round = input.rounds[ordinal];
    const previousRound = input.rounds[ordinal - 1];
    if (!round || round.status !== 'complete' || !isLocator(round.start) ||
      newStarts.has(round.id) || round.start.frameIndex !== entry.detectorFrameIndex ||
      !isLocator(entry.source) || !isLocator(entry.previous) || !validDiscard(entry.discard) ||
      entry.source.frameIndex >= round.start.frameIndex || entry.source.timeMs >= round.start.timeMs ||
      entry.previous.frameIndex + 1 !== entry.source.frameIndex || entry.previous.timeMs >= entry.source.timeMs ||
      (previousRound && entry.source.timeMs <= (previousRound.end?.timeMs ?? Infinity)) ||
      typeof entry.note !== 'string' || !entry.note.trim()) {
      throw new Error('Invalid reviewed opening or unexpected starting state: ' + entry?.roundId);
    }
    const frame = await reviewedFrames(video, seekIndex, entry);
    const [left, top, width, height] = entry.discard.bounds;
    if (left + width > frame.width || top + height > frame.height) throw new Error('Reviewed discard lies outside its frame.');
    const beforeIndex = snapshots.findIndex(snapshot => snapshot.source.frameIndex === round.start.frameIndex);
    const insertIndex = snapshots.findIndex(snapshot => snapshot.source.timeMs > frame.timeMs ||
      (snapshot.source.timeMs === frame.timeMs && (snapshot.source.frameIndex ?? Infinity) >= frame.frameIndex));
    if (insertIndex < 0 || insertIndex > beforeIndex || snapshots.slice(insertIndex, beforeIndex)
      .some(snapshot => snapshot.roundId != null && snapshot.roundId !== round.id)) {
      throw new Error('Reviewed opening would overlap a previous round: ' + round.id);
    }
    const first = snapshots[beforeIndex];
    const source = { frameIndex: frame.frameIndex, timeMs: frame.timeMs };
    const exists = snapshots[insertIndex].source.frameIndex === frame.frameIndex;
    let original = snapshots[insertIndex];
    if (!exists) {
      const recognized = recognizeFrame(frame);
      const { gap, visualChangeKey } = recognized.signals;
      original = { source, state: recognized.state, evidence: recognized.evidence,
        signals: { ...(gap ? { gap } : {}), ...(visualChangeKey ? { visualChangeKey } : {}) } };
    }
    if (original.state.settlement?.outcome) throw new Error('A reviewed opening cannot replace a terminal result.');
    const issues = original.state.issues.filter(issue => issue.path !== '/discardAnimation' &&
      !issue.path.startsWith('/discardAnimation/'));
    if (entry.discard.tile === null) issues.push({ path: '/discardAnimation/tile', reason: 'unknown' });
    const signals = { ...withoutOpeningSignal(original.signals), firstDiscard: true };
    const state = { ...original.state, discardAnimation: structuredClone(entry.discard), issues };
    snapshots[beforeIndex] = { ...first, signals: withoutOpeningSignal(first.signals) };
    for (let index = insertIndex; index < beforeIndex; index++) {
      snapshots[index] = { ...snapshots[index], roundId: round.id };
    }
    snapshots.splice(insertIndex, Number(exists), { ...original, source, roundId: round.id, state, signals });
    newStarts.set(round.id, source);
    corrections.push({ roundId: round.id, detectedStart: round.start, reviewedStart: source, previousFrame: entry.previous,
      detectedDiscard: first.state.discardAnimation ?? null, observedBeforeReview: original.state.discardAnimation ?? null,
      reviewedDiscard: entry.discard, wasRetainedSnapshot: exists, note: entry.note.trim() });
  }
  const startByRound = new Map();
  const endByRound = new Map();
  const reordered = snapshots.map((snapshot, sequence) => {
    if (snapshot.roundId != null) {
      if (!startByRound.has(snapshot.roundId)) startByRound.set(snapshot.roundId, sequence);
      endByRound.set(snapshot.roundId, sequence);
    }
    return { ...snapshot, sequence };
  });
  const rounds = input.rounds.map(round => ({ ...round, start: newStarts.get(round.id) ?? round.start,
    firstSnapshot: startByRound.get(round.id), lastSnapshot: endByRound.get(round.id) }));
  return { document: readSnapshotDocument({ ...input, snapshots: reordered, rounds }),
    report: { passed: true, source: input.source, corrections,
      scope: 'Source-bound opening observations reviewed against adjacent original frames. Detector output is retained separately.' } };
}
