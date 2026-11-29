import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { readSnapshotDocument } from '../src/phase1/read-snapshots.mjs';
import { knownMelds, tileCounts } from '../src/phase2/phase2-hand-efficiency.mjs';

const opponents = ['left', 'top', 'right'];

async function readSealed(directory, name, manifest) {
  const bytes = await readFile(join(directory, name));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const evidence = manifest.files?.[name];
  assert.ok(evidence?.bytes === bytes.length && evidence.sha256 === sha256,
    'Sealed evidence did not match: ' + name);
  return JSON.parse(bytes.toString('utf8'));
}

function countDecisionEvidence(document, rounds) {
  const ownTurns = {
    snapshots: 0, anyCompleteOpponent: 0, allOpponentsComplete: 0,
    seats: Object.fromEntries(opponents.map(position => [position, {
      nonNullConcealedHands: 0, completeConcealedHands: 0, visibleMeldEvidence: 0,
    }])),
  };
  let roundIndex = 0;
  for (const { source, state } of document.snapshots) {
    while (roundIndex < rounds.length && source.frameIndex >= rounds[roundIndex].end.frameIndex) roundIndex++;
    const round = rounds[roundIndex];
    if (!round) break;
    if (source.frameIndex < round.start.frameIndex || state.observation !== 'table' ||
        state.activeSeat !== 'bottom' || !(state.countdownSeconds > 0)) continue;
    ownTurns.snapshots++;
    let complete = 0;
    for (const [index, seat] of state.seats.entries()) {
      const count = ownTurns.seats[seat.position];
      if (!count) continue;
      count.nonNullConcealedHands += Number(seat.hand !== null);
      count.visibleMeldEvidence += Number(Boolean(seat.melds?.length || seat.visibleMeldFaces?.length));
      const groups = knownMelds(seat);
      const ambiguous = state.issues.some(issue => ['hand', 'melds'].some(field => {
        const path = '/seats/' + index + '/' + field;
        return issue.path === path || issue.path.startsWith(path + '/');
      }));
      const known = !ambiguous && groups !== null && Array.isArray(seat.hand) &&
        seat.hand.length === 16 - 3 * groups.length && tileCounts([...seat.hand, ...groups.flat()]) !== null;
      count.completeConcealedHands += Number(known);
      complete += Number(known);
    }
    ownTurns.anyCompleteOpponent += Number(complete > 0);
    ownTurns.allOpponentsComplete += Number(complete === opponents.length);
  }
  return ownTurns;
}

function countRevealTiming(reveals, roundById) {
  const report = { rounds: reveals.rounds.length, retainedIntervals: 0, intervalsAtOrBeforeResult: 0,
    firstAfterResultMs: null, lastAfterResultMs: null,
    maximumRecognizedFaces: Object.fromEntries(opponents.map(position => [position, 0])) };
  for (const { roundId, rows } of reveals.rounds) {
    const end = roundById.get(roundId)?.end;
    assert.ok(end, 'Unmatched reveal round: ' + roundId);
    for (const { source, through, reveal } of rows) {
      const delay = source.timeMs - end.timeMs;
      report.retainedIntervals++;
      if (delay <= 0 || source.frameIndex <= end.frameIndex) report.intervalsAtOrBeforeResult++;
      report.firstAfterResultMs = Math.min(report.firstAfterResultMs ?? Infinity, delay);
      report.lastAfterResultMs = Math.max(report.lastAfterResultMs ?? -Infinity, through.timeMs - end.timeMs);
      for (const { position, rows: groups } of reveal.seats) {
        if (!opponents.includes(position)) continue;
        const known = groups.flatMap(group => group.faces).filter(face => typeof face.tile === 'string').length;
        report.maximumRecognizedFaces[position] = Math.max(report.maximumRecognizedFaces[position], known);
      }
    }
  }
  return report;
}

try {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { output: { type: 'string' } } });
  if (positionals.length !== 1) throw new Error('用法：node scripts/phase2-calibration-coverage.mjs <已封存交付目錄> [--output <新報告.json>]');
  const [directory] = positionals;
  const manifest = JSON.parse(await readFile(join(directory, 'delivery-manifest.json'), 'utf8'));
  assert.equal(manifest.schemaVersion, 1, 'Unsupported sealed delivery version.');
  const [audit, reveals, data] = await Promise.all([
    readSealed(directory, 'round-audit.json', manifest),
    readSealed(directory, 'post-round-reveals.json', manifest),
    readSealed(directory, 'video-snapshots.json', manifest),
  ]);
  const document = readSnapshotDocument(data);
  assert.equal(document.source.kind, 'video');
  assert.equal(audit.source.sha256, document.source.sha256, 'Audit source mismatch.');
  assert.equal(reveals.source.sha256, document.source.sha256, 'Reveal source mismatch.');
  const rounds = audit.rounds.filter(round => round.start && round.end)
    .sort((first, second) => first.start.frameIndex - second.start.frameIndex);
  const report = {
    schemaVersion: 1, sourceSha256: document.source.sha256, rounds: rounds.length,
    retainedSnapshots: document.snapshots.length,
    live: countDecisionEvidence(document, rounds),
    postResult: countRevealTiming(reveals, new Map(rounds.map(round => [round.id, round]))),
  };
  const result = JSON.stringify(report, null, 2) + '\n';
  if (values.output) await writeFile(values.output, result, { flag: 'wx' });
  else process.stdout.write(result);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
