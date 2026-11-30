import assert from 'node:assert/strict';
import test from 'node:test';
import { parseNdjson, verifyLocalTableLog } from '../scripts/verify-local-table-log.mjs';

const epoch = Date.parse('2026-11-30T12:00:00Z');

function recording() {
  const entries = [
    ['session.start', {}, null, null],
    ['auto.toggle', { enabled: true }, null, null],
    ['round.start', { dealerWind: 0 }, 1, null],
    ['turn.start', { seat: 0 }],
    ['discard.wait', { seat: 0 }],
    ['ui.state', { wait: 'your-discard', activeSeat: '0', discardable: 17 }],
    ['auto.dispatch', { mode: 'tab-element', tile: 'N', slot: '16' }],
    ['ui.click', { face: '30', selectable: true, trusted: false, wait: 'your-discard' }],
    ['discard', { seat: 0, face: 30 }],
    ['turn.start', { seat: 1 }, 1, 2],
    ['round.win', { winner: 1, from: null }, 1, 2],
    ['round.score', { adjustments: [-300, 900, -300, -300] }, 1, 2],
  ];
  return entries.map(([type, details, round = 1, turn = 1], index) => ({
    session: 'session', type, details, round, turn, seq: index + 1, at: new Date(epoch + index * 10).toISOString(),
  }));
}

test('pairs automatic dispatch, programmatic tile click, engine discard and score', () => {
  const report = verifyLocalTableLog(recording());
  assert.equal(report.passed, true);
  assert.deepEqual(report.automaticDiscards.map(action => [action.round, action.turn, action.tile, action.face]), [[1, 1, 'N', 30]]);
  assert.deepEqual(report.outcomes[0].adjustments, [-300, 900, -300, -300]);
});

test('rejects stale input and an engine discard that fails to match the selected tile', () => {
  const stale = recording();
  stale[6].turn = 2;
  assert.match(verifyLocalTableLog(stale).errors.join('\n'), /stale, ineligible, or duplicate automatic dispatch/);

  const wrongTile = recording();
  wrongTile[8].details.face = 31;
  assert.match(verifyLocalTableLog(wrongTile).errors.join('\n'), /did not match the exact engine discard/);
});

test('rejects missing settlement and duplicate engine discards', () => {
  const missingScore = recording().slice(0, -1);
  assert.match(verifyLocalTableLog(missingScore).errors.join('\n'), /without a final score or draw/);

  const duplicate = recording();
  duplicate.splice(8, 0, { ...duplicate[8] });
  duplicate.forEach((row, index) => { row.seq = index + 1; });
  assert.match(verifyLocalTableLog(duplicate).errors.join('\n'), /duplicate engine discard/);
});

test('accepts a draw and rejects an unpaired programmatic click or a browser error', () => {
  const draw = recording().slice(0, -1);
  draw[10] = { ...draw[10], type: 'round.draw', details: { remaining: 0 } };
  assert.equal(verifyLocalTableLog(draw).outcomes[0].outcome, 'draw');
  assert.equal(verifyLocalTableLog(draw).passed, true);

  draw[6].type = 'ui.state';
  draw[9].type = 'error';
  const report = verifyLocalTableLog(draw);
  assert.match(report.errors.join('\n'), /programmatic click lacks a matching live dispatch/);
  assert.match(report.errors.join('\n'), /browser or automation error/);
});

test('cursor evidence covers the input interval, keeping unrelated movement out of the result', () => {
  const cursorSamples = [
    { t: epoch + 20, m: true },
    { t: epoch + 50, m: true },
    { t: epoch + 90, m: false },
    { t: epoch + 110, m: true },
  ];
  const report = verifyLocalTableLog(recording(), { cursorSamples });
  assert.equal(report.passed, true);
  assert.equal(report.cursor.windows[0].status, 'no-movement-observed');

  cursorSamples[2].m = true;
  const overlap = verifyLocalTableLog(recording(), { cursorSamples });
  assert.equal(overlap.passed, false);
  assert.equal(overlap.cursor.windows[0].status, 'movement-observed-cause-unknown');

  const uncovered = verifyLocalTableLog(recording(), { cursorSamples: cursorSamples.slice(0, 2) });
  assert.equal(uncovered.passed, false);
  assert.equal(uncovered.cursor.windows[0].status, 'coverage-missing');
});

test('reports malformed NDJSON with its file and line', () => {
  assert.throws(() => parseNdjson('{}\nnot a row\n', 'recording.ndjson'), /recording\.ndjson, line 2/);
});
