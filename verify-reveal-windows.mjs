import { readFile } from 'node:fs/promises';
import { buildVideoSeekIndex, decodeVideo } from './media.mjs';

const required = ['bottom', 'left', 'top', 'right'];

export async function verifyRevealWindows(supplement) {
  const fixture = JSON.parse(await readFile(new URL('./fixtures/reveal-windows.json', import.meta.url), 'utf8'));
  if (supplement.source?.sha256 !== fixture.sourceSha256) throw new Error('Reveal reference frames do not match the source.');
  const rows = supplement.rounds.flatMap(round => round.rows.map(row => ({ ...row, roundId: round.roundId })));
  function at(timeMs) {
    return rows.find(({ source, through }) => source.timeMs <= timeMs + 17 && through.timeMs >= timeMs - 17);
  }
  const geometry = fixture.reveals.map(timeMs => {
    const row = at(timeMs);
    const positions = row?.reveal.seats.map(seat => seat.position) ?? [];
    return { timeMs, source: row?.source ?? null, roundId: row?.roundId ?? null, positions,
      passed: required.every(position => positions.includes(position)) };
  });
  const negatives = fixture.noReveal.map(timeMs => ({ timeMs, passed: at(timeMs) == null }));
  const expected = fixture.expectedRoundsWithReveals;
  const found = supplement.rounds.filter(round => round.rows.length > 0).length;
  const roundCoverage = { expected, found, passed: expected == null || found === expected };
  return {
    geometry, negatives, roundCoverage,
    passed: roundCoverage.passed && [...geometry, ...negatives].every(row => row.passed),
    scope: 'Checks explicit face-up table geometry. It does not claim that every visible face is accurately labeled.',
  };
}

export async function verifyRevealFaces(video, observeRevealedHands) {
  const fixture = JSON.parse(await readFile(new URL('./fixtures/reveal-windows.json', import.meta.url), 'utf8'));
  const seekIndex = await buildVideoSeekIndex(video);
  const samples = new Map();
  const stats = { labeled: 0, correct: 0, unknown: 0, wrong: 0, alignmentFailures: 0 };
  const rows = [];
  for (const { timeMs, position, faces } of fixture.annotatedFaces) {
    if (!samples.has(timeMs)) {
      for await (const frame of decodeVideo(video, { seekIndex, startMs: timeMs, endMs: timeMs + 100, maxFrames: 1 })) {
        samples.set(timeMs, { reveal: observeRevealedHands(frame), source: { timeMs: frame.timeMs, frameIndex: frame.frameIndex } });
      }
    }
    const sample = samples.get(timeMs);
    const seat = sample?.reveal?.seats.find(seat => seat.position === position);
    const actual = seat?.rows.flatMap(row => row.faces.map(face => face.tile)) ?? [];
    stats.labeled += faces.length;
    if (actual.length !== faces.length) stats.alignmentFailures++;
    else {
      for (const [index, expected] of faces.entries()) {
        if (actual[index] === expected) stats.correct++;
        else if (actual[index] === null) stats.unknown++;
        else stats.wrong++;
      }
    }
    rows.push({ timeMs, position, expected: faces, actual, source: sample?.source ?? null });
  }
  return {
    ...stats, rows,
    passed: stats.alignmentFailures === 0 && stats.wrong === 0 && stats.correct >= fixture.minimumCorrectFaces,
    scope: 'Top and bottom rows on two draw frames excluded from the reveal glyph calibration.',
  };
}