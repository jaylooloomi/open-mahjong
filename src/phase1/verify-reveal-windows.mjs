import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { buildVideoSeekIndex, decodeVideo } from '../shared/media.mjs';

const required = ['bottom', 'left', 'top', 'right'];

export async function verifyRevealWindows(supplement) {
  const fixture = JSON.parse(await readFile(new URL('../../fixtures/reveal-windows.json', import.meta.url), 'utf8'));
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
  const fixture = JSON.parse(await readFile(new URL('../../fixtures/reveal-windows.json', import.meta.url), 'utf8'));
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(video)) hash.update(chunk);
  if (hash.digest('hex') !== fixture.sourceSha256) throw new Error('Reveal reference frames do not match the source.');

  const seekIndex = await buildVideoSeekIndex(video);
  const samples = new Map();

  async function score({ annotatedFaces, minimumCorrectFaces, expectedLabeledFaces, expectedUnresolvedFaces }, scope) {
    const stats = { labeled: 0, correct: 0, unknown: 0, wrong: 0, alignmentFailures: 0,
      unresolved: 0, unresolvedUnclaimed: 0, unsupportedClaims: 0 };
    const rows = [];
    for (const { timeMs, frameIndex, position, faces } of annotatedFaces) {
      if (!samples.has(timeMs)) {
        // A frame locator in the fixture pins an exact native frame. The tiny
        // lead-in avoids dropping its timestamp during FFmpeg seek conversion.
        const startMs = frameIndex == null ? timeMs : Math.max(0, timeMs - 0.001);
        for await (const frame of decodeVideo(video, { seekIndex, startMs, endMs: timeMs + 100, maxFrames: 1 })) {
          samples.set(timeMs, { reveal: observeRevealedHands(frame), source: { timeMs: frame.timeMs, frameIndex: frame.frameIndex } });
        }
      }
      const sample = samples.get(timeMs);
      const seat = sample?.reveal?.seats.find(seat => seat.position === position);
      const actual = seat?.rows.flatMap(row => row.faces.map(face => face.tile)) ?? [];
      const unresolved = faces.filter(face => face === null).length;
      stats.unresolved += unresolved;
      stats.labeled += faces.length - unresolved;
      const aligned = actual.length === faces.length && (frameIndex == null || sample?.source.frameIndex === frameIndex);
      if (!aligned) stats.alignmentFailures++;
      else {
        for (const [index, expected] of faces.entries()) {
          if (expected === null) {
            if (actual[index] === null) stats.unresolvedUnclaimed++;
            else stats.unsupportedClaims++;
          } else if (actual[index] === expected) stats.correct++;
          else if (actual[index] === null) stats.unknown++;
          else stats.wrong++;
        }
      }
      rows.push({ timeMs, position, expected: faces, actual, source: sample?.source ?? null,
        ...(frameIndex == null ? {} : { expectedFrameIndex: frameIndex }) });
    }
    const expectedCounts = (expectedLabeledFaces == null || stats.labeled === expectedLabeledFaces) &&
      (expectedUnresolvedFaces == null || stats.unresolved === expectedUnresolvedFaces);
    return {
      ...stats, rows, minimumCorrectFaces,
      passed: expectedCounts && stats.alignmentFailures === 0 && stats.wrong === 0 && stats.unsupportedClaims === 0 &&
        stats.correct >= minimumCorrectFaces,
      scope,
    };
  }

  const drawBaseline = await score(fixture, 'Top and bottom rows on two draw frames excluded from the reveal glyph calibration.');
  const winHoldout = await score(fixture.winFaceHoldout,
    'Top and bottom rows on four winning reveal frames excluded from glyph calibration, including explicitly unresolved crops.');
  return {
    ...drawBaseline,
    baselinePassed: drawBaseline.passed,
    winHoldout,
    passed: drawBaseline.passed && winHoldout.passed,
  };
}
