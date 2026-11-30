import { isCliEntry } from '../src/shared/cli-entry.mjs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { readSnapshotDocument } from '../src/phase1/read-snapshots.mjs';

function visibleDiscardCounts(state) {
  const uncertain = new Set(state.issues.map(issue => issue.path));
  return state.seats.map((seat, index) =>
    Array.isArray(seat.discards) && !uncertain.has('/seats/' + index + '/discards')
      ? seat.discards.length : null);
}

export function auditRounds(document) {
  const { snapshots, rounds, source } = readSnapshotDocument(document);
  if (source.kind !== 'video') throw new Error('Round audit needs a video document.');
  const inventory = rounds.map(round => {
    const first = snapshots.find(entry => entry.sequence === round.firstSnapshot);
    const last = snapshots.find(entry => entry.sequence === round.lastSnapshot);
    const spanMs = last.source.timeMs - first.source.timeMs;
    return {
      ...round, firstObserved: first.source, lastObserved: last.source, spanMs,
      outcomeEvidence: round.end ? last.state.settlement?.kind ?? 'recorded-terminal' : null,
      flags: [
        ...(!round.start ? ['missing-start'] : []),
        ...(!round.end ? ['missing-end'] : []),
        ...(round.outcome === 'unknown' ? ['unknown-outcome'] : []),
        ...(spanMs >= 360000 ? ['long-span-review'] : []),
      ],
    };
  });

  const terminalRuns = [];
  const setupCandidates = [];
  let lastTerminal;
  let lastPlayed;
  let pendingSetup;
  for (const { source: origin, state, signals } of snapshots) {
    const outcome = state.settlement?.outcome ?? signals?.roundResult;
    if (outcome === 'win' || outcome === 'draw') {
      if (!lastTerminal || lastTerminal.outcome !== outcome ||
        origin.timeMs - lastTerminal.last.timeMs > 7000) {
        lastTerminal = { outcome, first: origin, last: origin, roundId: null };
        terminalRuns.push(lastTerminal);
      }
      lastTerminal.last = origin;
    }

    if (pendingSetup && origin.timeMs - pendingSetup.source.timeMs > 8000) pendingSetup = null;
    if (state.observation !== 'table') continue;
    const counts = visibleDiscardCounts(state);
    const total = counts.reduce((sum, count) => sum + (count ?? 0), 0);
    const wall = state.remainingTiles;
    if (!Number.isSafeInteger(wall) || wall < 0 || wall > 84) continue;
    if (counts.every(count => count === 0) && wall >= 55 && lastPlayed &&
      origin.timeMs - lastPlayed.source.timeMs <= 60000 && wall - lastPlayed.wall >= 12) {
      pendingSetup ??= { source: origin, wall, previousPlay: lastPlayed };
    }
    const visibleAnimation = ['bottom','left','top','right'].includes(state.discardAnimation?.position);
    if (pendingSetup && (total > 0 || visibleAnimation)) {
      if (total <= 3 && wall >= Math.max(53, pendingSetup.wall - 5)) {
        setupCandidates.push({ ...pendingSetup, firstObservedDiscard: origin, roundId: null });
        lastPlayed = null;
      }
      pendingSetup = null;
    }
    if (total >= 6 && wall <= 47) lastPlayed = { source: origin, wall, visibleDiscards: total };
  }

  for (const terminal of terminalRuns) {
    const round = inventory.find(round => round.outcome === terminal.outcome &&
      round.end && round.end.timeMs >= terminal.first.timeMs - 1000 &&
      round.end.timeMs <= terminal.last.timeMs + 1000);
    terminal.roundId = round?.id ?? null;
  }
  for (const candidate of setupCandidates) {
    const expected = candidate.firstObservedDiscard.timeMs;
    const round = inventory.find(round => {
      const firstPlayed = (round.start ?? round.firstObserved).timeMs;
      return firstPlayed >= candidate.source.timeMs && Math.abs(firstPlayed - expected) <= 2000;
    });
    candidate.roundId = round?.id ?? null;
  }

  return {
    source, snapshots: snapshots.length, rounds: inventory, terminalRuns, setupCandidates,
    needsReview: {
      rounds: inventory.filter(round => round.flags.length).map(round => round.id),
      terminalRuns: terminalRuns.filter(terminal => !terminal.roundId),
      setupCandidates: setupCandidates.filter(candidate => !candidate.roundId),
    },
    scope: 'The audit checks exported visual evidence. A candidate is not proof of an unobserved boundary or outcome.',
  };
}

async function main() {
  const [, , input, output] = process.argv;
  if (!input || !output) throw new Error('Usage: node scripts/audit-rounds.mjs <video-snapshots.json> <audit.json>');
  const document = readSnapshotDocument(await readFile(input, 'utf8'));
  const audit = auditRounds(document);
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(audit, null, 2) + '\n');
  console.log(JSON.stringify({
    rounds: audit.rounds.length, terminalRuns: audit.terminalRuns.length,
    setupCandidates: audit.setupCandidates.length,
    unresolvedRounds: audit.needsReview.rounds.length,
    unmatchedTerminalRuns: audit.needsReview.terminalRuns.length,
    unmatchedSetupCandidates: audit.needsReview.setupCandidates.length,
  }));
}

export async function runCli() {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

if (isCliEntry(import.meta.url)) await runCli();
