import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyPacketWindow, verifyRoundEventLocators } from '../scripts/verify-round-clip.mjs';

test('a cut preserves each rational presentation timestamp and the exclusive video end', () => {
  const original = { pts: [100n, 105n, 108n, 115n, 117n], numerator: 1n, denominator: 100n, end: 120n };
  const clip = { pts: [0n, 6n, 20n], numerator: 1n, denominator: 200n, end: 24n };
  assert.deepEqual(verifyPacketWindow(original, clip, 1, 4), {
    sourceFirstFrame: 1, sourceEndFrameExclusive: 4, framesCompared: 3, sourceOffsetMs: 1050,
    sourceEndMsExclusive: 1170, clipVideoDurationMs: 120, sourceTimeBase: '1/100', clipTimeBase: '1/200',
  });
  assert.throws(() => verifyPacketWindow(original, { ...clip, pts: [0n, 7n, 20n] }, 1, 4),
    /timestamp mismatch at clip frame 1/);
  assert.throws(() => verifyPacketWindow(original, { ...clip, pts: [0n, 6n] }, 1, 4), /frame count differs/);
  assert.throws(() => verifyPacketWindow(original, { ...clip, end: 25n }, 1, 4), /duration differs/);
});

function eventFixture() {
  const original = { pts: [1n, 2n, 3n, 8n, 11n, 14n], numerator: 1n, denominator: 100n, end: 16n };
  const clip = { pts: [0n, 5n, 8n, 11n], numerator: 1n, denominator: 100n, end: 13n };
  const mapping = verifyPacketWindow(original, clip, 2, 6);
  const source = { kind: 'video', name: 'example.mp4', sha256: 'a'.repeat(64) };
  const outcome = 'win';
  const round = { id: 'round-1', status: 'complete', outcome, firstSnapshot: 0, lastSnapshot: 2 };
  const bounds = [10, 20, 30, 40];
  const animation = { position: 'right', tile: 'F', bounds };
  const settlement = { outcome, kind: 'self-draw-overlay' };
  const snapshots = [
    { timeMs: 0, state: { discardAnimation: { ...animation, tile: null } } },
    { timeMs: 50, state: { discardAnimation: animation } },
    { timeMs: 80, state: { settlement } },
    { timeMs: 110, state: { observation: 'settlement', settlement } },
  ].map(({ timeMs, state }, sequence) => ({
    source: { timeMs, frameIndex: sequence }, state, sequence, roundId: sequence < 3 ? round.id : null,
  }));
  const locate = sequence => {
    const { frameIndex, timeMs } = snapshots[sequence].source;
    return { frameIndex, timeMs, snapshotSequence: sequence, originalFrameIndex: frameIndex + 2, originalTimeMs: timeMs + 30 };
  };
  const stream = {
    schemaVersion: 1, source, offsets: { frameIndex: 2, timeMs: 30 },
    round: { id: round.id, status: round.status, outcome, start: locate(0), end: locate(2) },
    events: [
      { type: 'round-start', source: locate(0) },
      { type: 'discard-animation', position: 'right', tile: null, bounds, source: locate(0), through: locate(1),
        identified: { tile: 'F', source: locate(1), bounds } },
      { type: 'round-end', source: locate(2), outcome, settlementKind: settlement.kind },
      { type: 'post-result-settlement', source: locate(3), phase: 'post-result', settlement },
    ].map((entry, sequence) => ({ ...entry, sequence })),
  };
  return { stream, context: { document: { source, snapshots, rounds: [round] }, original, clip, mapping } };
}

test('validates every event locator, nested discard evidence, and post-result settlement independently', () => {
  const { stream, context } = eventFixture();
  assert.deepEqual(verifyRoundEventLocators(stream, context), {
    events: 4, locatorsChecked: 8,
    byType: { 'round-start': 1, 'discard-animation': 1, 'round-end': 1, 'post-result-settlement': 1 },
  });
  const drifted = structuredClone(stream);
  drifted.events[1].identified.source.originalTimeMs++;
  assert.throws(() => verifyRoundEventLocators(drifted, context), /does not match the clip snapshot and original video frame/);
  const absentTime = structuredClone(stream);
  absentTime.events[0].source.timeMs = null;
  assert.throws(() => verifyRoundEventLocators(absentTime, context), /does not match the clip snapshot and original video frame/);
  const wrongTile = structuredClone(stream);
  wrongTile.events[1].identified.tile = '7m';
  assert.throws(() => verifyRoundEventLocators(wrongTile, context), /identified discard evidence/i);
  const inventedSettlement = structuredClone(stream);
  inventedSettlement.events[3].settlement.kind = 'discard-win-overlay';
  assert.throws(() => verifyRoundEventLocators(inventedSettlement, context), /visible clip settlement snapshot/);
});
