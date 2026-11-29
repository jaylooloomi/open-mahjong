import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { decodeVideo } from './media.mjs';
import { recognizePhaseTwoFrame } from './phase2-live-frame.mjs';
import { createPhaseTwoVision } from './phase2-vision.mjs';
import { recognizeFrame } from './vision.mjs';

const positions = ['bottom', 'left', 'top', 'right'];
const frameGeometry = { width: 1150, height: 720, version: 'size-1' };
const context = { runId: 'run-1', matchId: 'match-1', mediaId: 'clip', originalOffsetMs: 20498.735576359464, originalOffsetFrame: 1224 };
const visibleHand = ['1m', '2m', '3m', '5m', '5m', 'E', '7m', '9m', '2p', '3p', '8p', '9p', '1s', '5s', '7s', '9s', null];

function sample(timeMs, {
  activeSeat = 'right', hand = visibleHand, rows = [[], [], [], []], melds = {}, countdownSeconds = 5,
  discardAnimation = null, observation = 'table', settlement = null, actionPrompts = null, delay = 20,
} = {}) {
  const handSlots = hand?.map((tile, i) => ({ id: `hand-${i}`, tile, bounds: [i * 65, 570, 63, 100] })) ?? null;
  return {
    source: { timeMs, frameIndex: timeMs }, observedAtMs: timeMs, availableAtMs: timeMs + delay, geometry: frameGeometry,
    observation: {
      handSlots,
      state: {
        observation, activeSeat, countdownSeconds, discardAnimation, settlement, actionPrompts, remainingTiles: 66,
        seats: positions.map((position, i) => ({ position, hand: i === 0 ? hand : null, discards: rows[i], melds: melds[position] ?? [], flowers: [] })),
        issues: [],
      },
    },
  };
}

test('an observed own countdown and expected concealed slot count expose individually located candidates', () => {
  const engine = createPhaseTwoVision(context);
  const table = engine.push(sample(100, { activeSeat: 'bottom' })).at(-1);
  assert.equal(table.turn.canDiscard, true);
  assert.equal(table.turn.eligibleSinceMs, 100);
  assert.equal(table.turn.deadlineAtMs, 4100);
  assert.deepEqual(table.turn.candidateSlots.filter(slot => slot.tile === '5m').map(slot => slot.id), ['hand-3', 'hand-4']);
  assert.equal(table.turn.candidateSlots.at(-1).tile, null);
  assert.equal(table.source.frameIndex + 1224, table.source.originalFrameIndex);
  assert.equal(engine.push(sample(200, { activeSeat: 'bottom', hand: visibleHand.slice(0, -1) })).at(-1).turn.canDiscard, null);
  const prompt = engine.push(sample(250, { activeSeat: 'bottom', actionPrompts: { visible: true } })).at(-1);
  assert.equal(prompt.turn.canDiscard, false);
  const knownAgain = engine.push(sample(300, { activeSeat: 'bottom', countdownSeconds: 3 })).at(-1);
  assert.equal(knownAgain.turnId, table.turnId);
  assert.equal(knownAgain.turn.eligibleSinceMs, 100);
  assert.equal(knownAgain.turn.deadlineAtMs, 2300);
  const ownThrow = engine.push(sample(350, { activeSeat: 'bottom', discardAnimation: { position: 'bottom', tile: '5m' } }));
  assert.equal(ownThrow.find(message => message.type === 'discard').turnId, table.turnId);
  assert.equal(ownThrow.at(-1).turn.canDiscard, false);
  assert.throws(() => engine.push(sample(100)), /seek/iu);
});

test('later identification and river confirmation share the initial discard identity without exposing future evidence', () => {
  const base = [sample(1), sample(160), sample(200, { discardAnimation: { position: 'right', tile: null } })];
  const leftFuture = createPhaseTwoVision(context);
  const rightFuture = createPhaseTwoVision(context);
  const prefix = base.flatMap(input => leftFuture.push(input));
  assert.deepEqual(prefix, base.flatMap(input => rightFuture.push(input)));
  const early = prefix.find(message => message.type === 'discard');
  assert.equal(early.discard.tile, null);
  const future = leftFuture.push(sample(220, { discardAnimation: { position: 'right', tile: '9p' } }));
  const updated = future.find(message => message.type === 'discard');
  assert.equal(updated.availableAtMs, 240);
  assert.equal(updated.discard.id, early.discard.id);
  assert.equal(updated.discard.tile, '9p');
  const alternate = rightFuture.push(sample(220, { discardAnimation: { position: 'right', tile: '2m' } }));
  assert.equal(alternate.find(message => message.type === 'discard').discard.tile, '2m');
  assert.equal(early.discard.tile, null);

  const rows = [[], [], [], ['9p']];
  assert.equal(leftFuture.push(sample(400, { rows })).some(message => message.type === 'discard'), false);
  const confirmed = leftFuture.push(sample(550, { rows })).find(message => message.type === 'discard');
  assert.equal(confirmed.discard.id, early.discard.id);
  assert.equal(confirmed.source.timeMs, 400);
  assert.equal(confirmed.availableAtMs, 570);
});

test('late settlement evidence shares its identity and unresolved gaps invalidate eligibility', () => {
  const engine = createPhaseTwoVision(context);
  const initial = engine.push(sample(50, { activeSeat: 'bottom' }));
  const gap = engine.push(sample(200, { observation: 'unknown' }));
  assert.equal(gap[0].gap.status, 'open');
  assert.equal(gap.at(-1).turn.canDiscard, null);
  const result = engine.push(sample(300, { observation: 'settlement', settlement: { outcome: 'win' } }));
  assert.equal(result[0].gap.status, 'close');
  assert.equal(result[1].settlement.selfResult, null);
  const details = { outcome: 'win', roles: { bottom: { label: '自摸' } }, currencyDeltas: { bottom: { value: 120 } } };
  const latest = engine.push(sample(500, { observation: 'settlement', settlement: details }));
  assert.deepEqual(latest[0].settlement, { id: result[1].settlement.id, outcome: 'win', selfResult: 'win', netDelta: 120 });
  assert.equal(engine.push(sample(600, { observation: 'settlement', settlement: details })).some(event => event.type === 'settlement'), false);
  engine.push(sample(700));
  const fresh = engine.push(sample(850, { activeSeat: 'bottom' })).at(-1);
  assert.notEqual(fresh.roundId, initial.at(-1).roundId);
  assert.equal(fresh.turn.canDiscard, true);
});

test('a claim can remove the known claimed tile without erasing history or unrelated river evidence', () => {
  const engine = createPhaseTwoVision(context);
  const events = [];
  const take = (time, options) => events.push(...engine.push(sample(time, options)));
  take(10);
  take(160);
  const rightF = [[], [], [], ['F']];
  take(250, { discardAnimation: { position: 'right', tile: 'F' } });
  take(400, { rows: rightF });
  take(550, { rows: rightF });
  take(700, { rows: rightF, discardAnimation: { position: 'left', tile: 'P' } });
  const withLeft = [[], ['P'], [], ['F']];
  take(800, { rows: withLeft });
  take(950, { rows: withLeft });
  const joinedBottom = { melds: { bottom: [['P', 'P', 'P']] } };
  take(1000, { ...joinedBottom });
  take(1160, { ...joinedBottom });
  take(1200, { ...joinedBottom, rows: rightF });
  take(1370, { ...joinedBottom, rows: rightF });
  const ledger = events.at(-1).state.discardHistory;
  assert.deepEqual(ledger.map(({ position, tile }) => [position, tile]), [['right', 'F'], ['left', 'P']]);
  take(1500, { ...joinedBottom, rows: rightF, discardAnimation: { position: 'left', tile: 'P' } });
  take(1600, { ...joinedBottom, rows: withLeft });
  take(1760, { ...joinedBottom, rows: withLeft });
  assert.deepEqual(events.at(-1).state.discardHistory.map(({ position, tile }) => [position, tile]), [['right', 'F'], ['left', 'P'], ['left', 'P']]);
});

const delivery = process.env.OPEN_MAHJONG_PHASE2_ROUND_ONE;
const actual = delivery && existsSync(new URL('./vision-templates.local.json', import.meta.url));

test('real clip pixels expose hand slots at opening and a cold mid-round attach while preserving Phase 1', { skip: !actual }, async () => {
  const media = join(delivery, 'round.mp4');
  for (const [startMs, expectedSlots] of [[6020, 17], [38180, 14]]) {
    const engine = createPhaseTwoVision(context);
    let eligible = null;
    for await (const frame of decodeVideo(media, { startMs, endMs: startMs + 140, sampleIntervalMs: 0 })) {
      const observation = recognizePhaseTwoFrame(frame);
      assert.deepEqual(observation.state, recognizeFrame(frame).state);
      assert.equal(observation.handSlots?.length, observation.state.seats[0].hand?.length ?? null);
      const table = engine.push({
        source: frame, observedAtMs: frame.timeMs, availableAtMs: frame.timeMs + 15,
        geometry: frameGeometry, observation,
      }).at(-1);
      if (table.turn.canDiscard) { eligible = table; break; }
    }
    assert.ok(eligible, `own turn within verified frame window starting ${startMs}ms`);
    assert.equal(eligible.turn.candidateSlots.length, expectedSlots);
    assert.equal(eligible.turn.countdownSeconds, 5);
    assert.ok(eligible.turn.candidateSlots.every(slot => slot.bounds[1] === 568 && slot.bounds[2] === 65));
  }
});

test('first-round live observations match the discard and settlement oracle without reading its future', { skip: !actual }, async () => {
  const oracle = JSON.parse(readFileSync(new URL('./fixtures/phase-two-round-one.json', import.meta.url), 'utf8'));
  const engine = createPhaseTwoVision(context);
  const discards = new Map();
  const results = [];
  const gaps = [];
  const ownTurns = new Set();
  // At 100 ms sampling the two adjacent frames of the late animation may be
  // missed. The settled river must nonetheless identify the one discard.
  for await (const frame of decodeVideo(join(delivery, 'round.mp4'), { endMs: 85000, sampleIntervalMs: 100 })) {
    const observation = recognizePhaseTwoFrame(frame);
    const messages = engine.push({
      source: frame, observedAtMs: frame.timeMs, availableAtMs: frame.timeMs + 20,
      geometry: frameGeometry, observation,
    });
    for (const message of messages) {
      if (message.type === 'discard') {
        if (!discards.has(message.discard.id)) discards.set(message.discard.id, []);
        discards.get(message.discard.id).push(message);
      }
      if (message.type === 'gap') gaps.push(message);
      if (message.type === 'settlement') results.push(message);
      if (message.type === 'table' && message.turn.canDiscard) ownTurns.add(message.turnId);
    }
  }
  assert.equal(ownTurns.size, 6);
  const opening = oracle.cases.openingDiscard.expectedDiscard;
  const [, openingSource] = oracle.cases.openingDiscard.observations;
  const firstAction = [...discards.values()][0];
  assert.equal(firstAction[0].discard.position, opening.position);
  assert.equal(firstAction[0].discard.tile, opening.tile);
  assert.ok(firstAction[0].source.timeMs >= openingSource.source.timeMs);
  assert.deepEqual(firstAction.map(message => message.discard.evidence), ['animation', 'river']);
  const [lateSource] = oracle.cases.lateDiscardFace.observations;
  const late = [...discards.values()].filter(messages => messages.at(-1).discard.position === lateSource.position &&
    messages.at(-1).discard.tile === lateSource.identified.tile &&
    messages[0].source.timeMs >= lateSource.source.timeMs && messages[0].source.timeMs < 26000);
  assert.equal(late.length, oracle.cases.lateDiscardFace.expectedDiscard.count);
  assert.equal(late[0][0].discard.tile, null);
  assert.ok(late[0].at(-1).availableAtMs >= lateSource.identified.source.timeMs);
  const [, , end] = oracle.cases.resultAfterGap.observations;
  assert.ok(gaps.some(message => message.gap.status === 'open' && message.source.timeMs > 77000 &&
    message.source.timeMs < end.source.timeMs));
  assert.equal(new Set(results.map(message => message.settlement.id)).size, oracle.cases.resultAfterGap.expectedSettlementCount);
  assert.equal(results[0].settlement.selfResult, null);
  assert.equal(results[0].settlement.outcome, end.outcome);
  assert.equal(results.at(-1).settlement.selfResult, 'win');
  assert.ok(results.at(-1).source.timeMs > results[0].source.timeMs);
});
