import { postRoundWindows } from '../../scripts/post-round-replay.mjs';

const positions = new Set(['bottom', 'left', 'top', 'right']);
const tileCode = /^(?:[1-9][mps]|[ESWNCFP])$/u;
const validBounds = value => Array.isArray(value) && value.length === 4 &&
  value.every(Number.isSafeInteger) && value[0] >= 0 && value[1] >= 0 && value[2] > 0 && value[3] > 0;
const validLocator = source => Number.isFinite(source?.timeMs) &&
  Number.isSafeInteger(source.frameIndex) && source.frameIndex >= 0;

function evidenceSeats(value) {
  if (value?.layout !== 'settlement-table-v1' || !Array.isArray(value.seats) || value.seats.length === 0) {
    throw new Error('Invalid face-up reveal.');
  }
  const seen = new Set();
  for (const seat of value.seats) {
    if (!positions.has(seat?.position) || seen.has(seat.position) || !Array.isArray(seat.rows) ||
      (seat.unresolvedSpans != null && (!Array.isArray(seat.unresolvedSpans) ||
        !seat.unresolvedSpans.every(validBounds))) || (!seat.rows.length && !seat.unresolvedSpans?.length)) {
      throw new Error('Invalid revealed seat.');
    }
    seen.add(seat.position);
    for (const row of seat.rows) {
      if (!validBounds(row?.bounds) || !Array.isArray(row.faces) || row.faces.length < 1 ||
        row.faces.some(face => !validBounds(face?.bounds) || (face.tile !== null && (typeof face.tile !== 'string' || !tileCode.test(face.tile))))) {
        throw new Error('Invalid revealed face bounds or label.');
      }
    }
  }
  return value.seats;
}

export function reviewRevealExamples(document, supplement) {
  const result = new Map();
  if (supplement == null) return result;
  if (supplement.schemaVersion !== 1 || supplement.source?.sha256 !== document.source.sha256 ||
    !Array.isArray(supplement.rounds)) throw new Error('Face-up reveal data does not match the video.');
  const windows = new Map(postRoundWindows(document).map(window => [window.roundId, window]));
  const byRound = new Map(document.rounds.map((round, i) => [round.id, [round, document.rounds[i + 1]]]));
  const bySequence = new Map(document.snapshots.map(snapshot => [snapshot.sequence, snapshot.source]));
  const lastFrame = document.snapshots.at(-1).source.frameIndex;
  const seen = new Set();
  for (const round of supplement.rounds) {
    const window = windows.get(round.roundId);
    if (!window || seen.has(round.roundId) || !Array.isArray(round.rows) || round.outcome !== window.outcome ||
      round.startMs !== window.startMs || round.endMs !== window.endMs) {
      throw new Error('Invalid reveal round or mismatched replay window.');
    }
    const [current, next] = byRound.get(round.roundId);
    const nextFrame = next?.start?.frameIndex ?? bySequence.get(next?.firstSnapshot)?.frameIndex;
    const frameLimit = Math.min(nextFrame ?? Infinity, lastFrame == null ? Infinity : lastFrame + 1);
    seen.add(round.roundId);
    let best;
    let previous = null;
    for (const { source, through, reveal } of round.rows) {
      if (!validLocator(source) || !validLocator(through) || source.timeMs < window.startMs ||
        through.timeMs >= window.endMs || through.timeMs < source.timeMs || through.frameIndex < source.frameIndex ||
        (current.end.frameIndex != null && source.frameIndex <= current.end.frameIndex) ||
        through.frameIndex >= frameLimit ||
        (previous && (previous.timeMs >= source.timeMs || previous.frameIndex >= source.frameIndex))) {
        throw new Error('A face-up observation falls outside its post-result window.');
      }
      previous = through;
      const seats = evidenceSeats(reveal);
      const faces = seats.flatMap(seat => seat.rows.flatMap(row => row.faces));
      const knownFaces = faces.filter(face => face.tile !== null).length;
      const stableMs = through.timeMs - source.timeMs;
      if (!best || knownFaces > best.knownFaces ||
        (knownFaces === best.knownFaces && stableMs > best.stableMs)) {
        best = { source, through, seats, knownFaces, stableMs };
      }
    }
    if (best) result.set(round.roundId, best);
  }
  return result;
}
