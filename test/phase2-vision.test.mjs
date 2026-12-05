import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { localProfileInput, visionProfileFiles } from '../src/shared/local-vision-profiles.mjs';
import { buildVideoSeekIndex, decodeVideo, videoPresentationTimes } from '../src/shared/media.mjs';
import { recognizePhaseTwoFrame } from '../src/phase2/phase2-live-frame.mjs';
import { createPhaseTwoVision } from '../src/phase2/phase2-vision.mjs';
import { recognizeFrame } from '../src/phase1/vision.mjs';
import { createWindowsPhaseTwoLive } from '../src/phase2/windows-live.mjs';

const positions = ['bottom', 'left', 'top', 'right'];
const frameGeometry = { width: 1150, height: 720, version: 'size-1' };
const context = { runId: 'run-1', matchId: 'match-1', mediaId: 'clip', originalOffsetMs: 20498.735576359464, originalOffsetFrame: 1224 };
const visibleHand = ['1m', '2m', '3m', '5m', '5m', 'E', '7m', '9m', '2p', '3p', '8p', '9p', '1s', '5s', '7s', '9s', null];

function sample(timeMs, {
  activeSeat = 'right', hand = visibleHand, rows = [[], [], [], []], melds = {}, countdownSeconds = 5,
  discardAnimation = null, observation = 'table', settlement = null, actionPrompts = null, delay = 20, remainingTiles = 66,
} = {}) {
  const handSlots = hand?.map((tile, i) => ({ id: `hand-${i}`, tile, bounds: [i * 65, 570, 63, 100] })) ?? null;
  return {
    source: { timeMs, frameIndex: timeMs }, observedAtMs: timeMs, availableAtMs: timeMs + delay, geometry: frameGeometry,
    observation: {
      handSlots,
      state: {
        observation, activeSeat, countdownSeconds, discardAnimation, settlement, actionPrompts, remainingTiles,
        seats: positions.map((position, i) => ({ position, hand: i === 0 ? hand : null, discards: rows[i], melds: melds[position] ?? [], flowers: [] })),
        issues: [],
      },
    },
  };
}

test('a verified empty opening after a Windows capture gap starts a new round without a settlement frame', () => {
  const engine = createPhaseTwoVision(context);
  assert.equal(engine.push(sample(100, { rows: [[], ['1m'], [], []] })).at(-1).roundId, 'round-1');
  const restored = sample(2300, { activeSeat: null, remainingTiles: null });
  restored.observation.signals = { practiceTable: { openingAfterGap: true }, confirmedVisibleDiscards: [],
    discardHistoryComplete: true };
  assert.equal(engine.push(restored).at(-1).roundId, 'round-2');
  assert.equal(engine.push(sample(2600)).at(-1).roundId, 'round-2');
});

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

test('a confirmed practice history emits each discard only once, including equal consecutive faces', () => {
  const engine = createPhaseTwoVision(context);
  const last = { tile: '2m', position: 'left' };
  function observe(timeMs, history, discardHistoryComplete = true) {
    const input = sample(timeMs, { discardAnimation: last, rows: [[], [last.tile], [], []] });
    input.observation.signals = { confirmedVisibleDiscards: history, discardHistoryComplete };
    return engine.push(input);
  }
  assert.equal(observe(100, []).some(event => event.type === 'discard'), false);
  const first = observe(110, [last]).find(event => event.type === 'discard');
  assert.equal(first.discard.evidence, 'river');
  assert.equal(observe(430, [last]).some(event => event.type === 'discard'), false);
  const addition = observe(440, [last, last], false);
  const second = addition.find(event => event.type === 'discard');
  assert.equal(second.discard.tile, last.tile);
  assert.notEqual(first.discard.id, second.discard.id);
  assert.equal(addition.at(-1).state.discardHistoryComplete, false);
  const draw = sample(450, { observation: 'settlement', settlement: { outcome: 'draw' } });
  draw.observation.signals = { confirmedVisibleDiscards: [last, last, last], discardHistoryComplete: false };
  assert.deepEqual(engine.push(draw).map(event => event.type), ['discard', 'settlement', 'table']);
});

test('a complete practice history emits the opening discard when the first interactive frame already contains it', () => {
  const firstDiscard = { position: 'bottom', tile: 'W' };
  const acrossOpening = (engine, base, discardHistoryComplete) => {
    const start = sample(base, { observation: 'unknown' });
    start.observation.signals = { roundStartVisible: true };
    engine.push(start);
    const first = sample(base + 100, { rows: [null, null, null, null], remainingTiles: null });
    first.observation.signals = { confirmedVisibleDiscards: [firstDiscard], discardHistoryComplete };
    return engine.push(first);
  };
  const complete = createPhaseTwoVision(context);
  const first = acrossOpening(complete, 100, true);
  assert.deepEqual(first.find(event => event.type === 'discard').discard, {
    ...firstDiscard, id: 'round-1/discard-1', evidence: 'river', ordering: 'observed',
  });
  assert.equal(first.at(-1).state.discardHistoryComplete, true);
  complete.push(sample(500, { observation: 'settlement', settlement: { outcome: 'draw' } }));
  const next = acrossOpening(complete, 700, true);
  assert.equal(next.find(event => event.type === 'discard').discard.id, 'round-2/discard-1');

  const partial = acrossOpening(createPhaseTwoVision(context), 100, false);
  assert.equal(partial.some(event => event.type === 'discard'), false);
  assert.equal(partial.at(-1).state.discardHistoryComplete, false);
});

test('a desktop river emits only a witnessed append, with unknown history and no native turn inferred from the wind badge', () => {
  const engine = createPhaseTwoVision(context);
  const empty = { empty: true, tile: null };
  const occupied = { empty: false, present: true, tile: null };
  const incoming = { empty: false, present: true, tile: '9p' };
  const hidden = { empty: false, tile: null };
  function take(time, slots, observation = 'table') {
    const input = sample(time, { observation, activeSeat: 'bottom', rows: [null, null, null, null], countdownSeconds: null });
    input.observation.signals = { discardEligibilityUnknown: true, visibleRiverSlots: { right: slots } };
    return engine.push(input);
  }
  assert.equal(take(10, [occupied, empty]).at(-1).turn.canDiscard, null);
  assert.equal(take(160, [occupied, empty]).at(-1).state.discardHistoryComplete, false);
  assert.equal(take(360, [occupied, incoming]).some(message => message.type === 'discard'), false);
  const confirmation = take(520, [occupied, incoming]);
  const discard = confirmation.find(message => message.type === 'discard');
  assert.deepEqual(discard.discard, { id: 'round-1/discard-1', position: 'right', tile: '9p', evidence: 'river', ordering: 'observed' });
  assert.equal(discard.source.timeMs, 360);
  assert.equal(discard.availableAtMs, 540);
  assert.equal(confirmation.at(-1).state.discardHistoryComplete, false);
  take(690, [hidden, empty]);
  take(850, [hidden, empty]);
  assert.equal(take(1040, [hidden, incoming]).some(message => message.type === 'discard'), false);
  assert.equal(take(1210, [hidden, incoming]).some(message => message.type === 'discard'), false);
  take(1370, [], 'unknown');
  take(1550, [occupied, incoming]);
  assert.equal(take(1730, [occupied, incoming]).some(message => message.type === 'discard'), false);
});

test('a verified local discard window expires without claiming a displayed countdown', () => {
  const engine = createPhaseTwoVision(context);
  const pull = time => {
    const frame = sample(time, { activeSeat: 'bottom', countdownSeconds: null });
    frame.observation.signals = { observedLocalDiscardWindow: true, orderedVisibleDiscards: [] };
    return engine.push(frame).at(-1);
  };
  const initial = pull(100).turn;
  assert.equal(initial.canDiscard, true);
  assert.equal(initial.countdownSeconds, null);
  assert.equal(initial.deadlineAtMs, 5100);
  assert.equal(pull(500).turn.deadlineAtMs, 5100);
});

test('an ordered tagged discard can be claimed without erasing it or losing order on later adds', () => {
  const engine = createPhaseTwoVision(context);
  const self = { position: 'bottom', tile: '1m' };
  const other = { position: 'right', tile: '8s' };
  function take(time, sequence, activeSeat = 'right', observation = 'table') {
    const rows = positions.map(position => sequence.filter(entry => entry.position === position).map(entry => entry.tile));
    const frame = sample(time, { rows, activeSeat, observation });
    frame.observation.signals = { orderedVisibleDiscards: sequence };
    return engine.push(frame);
  }
  const start = take(10, [], 'bottom').at(-1);
  take(260, [self]);
  const own = take(420, [self]).find(event => event.type === 'discard');
  assert.equal(own.discard.tile, self.tile);
  take(590, []);
  assert.equal(take(760, []).some(event => event.type === 'discard'), false);
  take(980, [other]);
  const recovered = take(1150, [other]);
  assert.equal(recovered.find(event => event.type === 'discard').discard.position, other.position);
  assert.deepEqual(recovered.at(-1).state.discardHistory.map(({ tile }) => tile), [self.tile, other.tile]);
  assert.equal(start.state.discardHistoryComplete, true);
  assert.equal(recovered.at(-1).state.discardHistoryComplete, true);
  take(1340, [], 'right', 'unknown');
  take(1520, [other, self]);
  const joined = take(1710, [other, self]);
  assert.equal(joined.some(event => event.type === 'discard'), false);
  assert.equal(joined.at(-1).state.discardHistoryComplete, false);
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

test('a visible practice start opens a new round after settlement with no readable wall count', () => {
  const engine = createPhaseTwoVision(context);
  const settled = engine.push(sample(100, { observation: 'settlement', settlement: { outcome: 'draw' } })).at(-1);
  const emptyTable = time => sample(time, { activeSeat: 'bottom', remainingTiles: null, countdownSeconds: null });
  assert.equal(engine.push(emptyTable(200)).at(-1).turn.canDiscard, null);
  assert.equal(engine.push(emptyTable(330)).at(-1).roundId, settled.roundId);
  const start = sample(400, { observation: 'unknown' });
  start.observation.signals = { roundStartVisible: true };
  engine.push(start);
  engine.push(sample(450, { observation: 'unknown' }));
  const withOldWall = time => sample(time, { activeSeat: 'bottom', remainingTiles: 8 });
  assert.equal(engine.push(withOldWall(510)).at(-1).roundId, settled.roundId);
  assert.equal(engine.push(withOldWall(645)).at(-1).roundId, settled.roundId);
  assert.equal(engine.push(emptyTable(700)).at(-1).turn.canDiscard, null);
  const newRound = engine.push(emptyTable(825)).at(-1);
  assert.equal(newRound.roundId, 'round-2');
  assert.equal(newRound.turnId, 'round-2/turn-1');
  assert.equal(newRound.turn.canDiscard, true);
  assert.equal(engine.push(emptyTable(960)).at(-1).roundId, newRound.roundId);
});

function practiceSample(time, { wall = null, riverCount = null, resumedAfterSettlement = false,
  history = [], historyComplete = false, ...state } = {}) {
  const input = sample(time, { remainingTiles: wall, rows: [null, null, null, null], countdownSeconds: null, ...state });
  input.observation.signals = {
    practiceTable: { resumedAfterSettlement, wall, riverCount },
    confirmedVisibleDiscards: history,
    discardHistoryComplete: historyComplete,
    observedLocalDiscardWindow: state.activeSeat === 'bottom',
  };
  return input;
}

test('a visible start after a browser reload abandons an unsettled round', () => {
  const engine = createPhaseTwoVision(context);
  const old = engine.push(practiceSample(100, { wall: 22, riverCount: 17, activeSeat: 'left' })).at(-1);
  const start = sample(200, { observation: 'unknown' });
  start.observation.signals = { roundStartVisible: true };
  engine.push(start);
  const fresh = engine.push(practiceSample(330, { riverCount: 0, activeSeat: 'bottom' })).at(-1);
  assert.notEqual(fresh.roundId, old.roundId);
  assert.equal(fresh.turnId, 'round-2/turn-1');
  assert.equal(engine.push(practiceSample(450, { riverCount: 0, activeSeat: 'bottom' })).at(-1).roundId, fresh.roundId);
});

test('practice resumes a new round after a result and replenished wall even when the opening river was missed', () => {
  const engine = createPhaseTwoVision(context);
  engine.push(practiceSample(100, { wall: 17, riverCount: 21 }));
  const result = engine.push(sample(200, { observation: 'settlement', settlement: { outcome: 'win' } }));
  assert.equal(result.at(-1).roundId, 'round-1');
  engine.push(sample(300, { observation: 'unknown' }));
  const opening = practiceSample(410, { wall: 58, activeSeat: 'bottom', resumedAfterSettlement: true,
    riverCount: 2, historyComplete: true });
  const before = engine.push(opening).at(-1);
  assert.equal(before.roundId, 'round-1');
  assert.equal(before.turn.canDiscard, null);
  const lateOpening = engine.push(practiceSample(550, { wall: 57, activeSeat: 'bottom', riverCount: 3,
    historyComplete: true })).at(-1);
  assert.equal(lateOpening.roundId, 'round-2');
  assert.equal(lateOpening.turnId, 'round-2/turn-1');
  assert.equal(lateOpening.turn.canDiscard, true);
  assert.equal(lateOpening.state.discardHistoryComplete, false);
  const next = engine.push(practiceSample(760, { wall: 56, riverCount: 4,
    history: [{ position: 'left', tile: '9p' }] }));
  assert.equal(next.find(message => message.type === 'discard').discard.id, 'round-2/discard-1');
  assert.equal(next.at(-1).state.discardHistoryComplete, false);
});

test('practice can corroborate a fresh river without a wall read while excluding blank and interrupted returns', () => {
  const engine = createPhaseTwoVision(context);
  engine.push(practiceSample(100, { riverCount: 16 }));
  engine.push(sample(200, { observation: 'settlement', settlement: { outcome: 'draw' } }));
  const blank = { wall: 58, riverCount: 0, activeSeat: null, rows: [[], [], [], []] };
  assert.equal(engine.push(practiceSample(330, { ...blank, resumedAfterSettlement: true })).at(-1).roundId, 'round-1');
  assert.equal(engine.push(practiceSample(460, blank)).at(-1).roundId, 'round-1');
  assert.equal(engine.push(practiceSample(600, { riverCount: 1 })).at(-1).roundId, 'round-1');
  engine.push(sample(650, { observation: 'unknown' }));
  assert.equal(engine.push(practiceSample(800, { riverCount: 1 })).at(-1).roundId, 'round-1');
  const opened = engine.push(practiceSample(930, { riverCount: 2 })).at(-1);
  assert.equal(opened.roundId, 'round-2');
  assert.equal(opened.state.discardHistoryComplete, false);
  assert.equal(engine.push(practiceSample(1100, { riverCount: 2 })).at(-1).roundId, 'round-2');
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

test('a confirmed self chi supplies the two hand tiles and expires after the following discard', () => {
  const engine = createPhaseTwoVision(context);
  engine.push(sample(1, { activeSeat: 'left' }));
  engine.push(sample(200, { activeSeat: 'left', discardAnimation: { position: 'left', tile: '3m' } }));
  const options = { activeSeat: 'bottom', hand: visibleHand.slice(0, 14), melds: { bottom: [['3m', '4m', '5m']] } };
  const afterCall = engine.push(sample(350, options)).at(-1);
  assert.equal(afterCall.turn.canDiscard, true);
  assert.deepEqual(afterCall.turn.precedingCall, { type: 'chi', claimedTile: '3m', handTiles: ['4m', '5m'] });
  assert.equal(afterCall.turn.precedingCallUnknownReason, null);
  assert.deepEqual(engine.push(sample(500, options)).at(-1).turn.precedingCall, afterCall.turn.precedingCall);
  const next = engine.push(sample(600, { ...options, discardAnimation: { position: 'bottom', tile: '1m' } })).at(-1);
  assert.equal(next.turn.precedingCall, null);
  const sameMeldLater = engine.push(sample(900, options)).at(-1);
  assert.equal(sameMeldLater.turn.precedingCall, null);
});

test('a confirmed pon may show advice through its optional ready tray while claim and win trays stay blocked', () => {
  const engine = createPhaseTwoVision(context);
  engine.push(sample(1, { activeSeat: 'left' }));
  engine.push(sample(200, { activeSeat: 'left', discardAnimation: { position: 'left', tile: 'P' } }));
  const afterCall = { activeSeat: 'bottom', hand: visibleHand.slice(0, 14), melds: { bottom: [['P', 'P', 'P']] } };
  const buttons = [
    { label: '吃', enabled: false, kind: 'action' }, { label: '碰', enabled: false, kind: 'action' },
    { label: '槓', enabled: false, kind: 'action' }, { label: null, enabled: null, kind: 'action' },
    { label: '胡', enabled: false, kind: 'action' }, { label: '取消', enabled: true, kind: 'control' },
  ];
  const tray = { visible: true, layout: 'ready', buttons };
  assert.equal(engine.push(sample(300, { ...afterCall, actionPrompts: tray,
    hand: afterCall.hand.with(0, null) })).at(-1).turn.canDiscard, null);
  const ready = engine.push(sample(350, { ...afterCall, actionPrompts: tray })).at(-1);
  assert.equal(ready.turn.canDiscard, true);
  assert.equal(ready.turn.advisoryOnly, true);
  assert.equal(ready.turn.candidateSlots.length, 14);
  assert.equal(ready.turn.precedingCall?.type, 'pon');
  for (const [time, prompt] of [
    [400, { ...tray, buttons: buttons.with(1, { ...buttons[1], enabled: true }) }],
    [450, { ...tray, buttons: buttons.with(2, { ...buttons[2], label: null, enabled: null }) }],
    [500, { ...tray, buttons: buttons.with(4, { ...buttons[4], label: '自摸', enabled: true }) }],
    [550, { ...tray, buttons: buttons.slice(0, 5) }],
    [600, { ...tray, layout: null }],
  ]) {
    const blocked = engine.push(sample(time, { ...afterCall, actionPrompts: prompt })).at(-1);
    assert.equal(blocked.turn.canDiscard, false);
    assert.equal(blocked.turn.candidateSlots, null);
  }
  const cold = createPhaseTwoVision(context);
  assert.equal(cold.push(sample(350, { ...afterCall, actionPrompts: tray })).at(-1).turn.canDiscard, false);
});

test('a cold attach, unresolved source, or a declaration prompt stays unknown until supported', () => {
  const options = { activeSeat: 'bottom', hand: visibleHand.slice(0, 14), melds: { bottom: [['P', 'P', 'P']] } };
  const cold = createPhaseTwoVision(context);
  const afterColdAttach = cold.push(sample(1, options)).at(-1);
  assert.equal(afterColdAttach.turn.precedingCall, null);
  assert.equal(afterColdAttach.turn.precedingCallUnknownReason, 'missing-prior-meld-count');

  const witnessedOpponent = createPhaseTwoVision(context);
  witnessedOpponent.push(sample(1, { ...options, activeSeat: 'left' }));
  const freshOwn = witnessedOpponent.push(sample(200, options)).at(-1);
  assert.equal(freshOwn.turn.precedingCall, null);
  assert.equal(freshOwn.turn.precedingCallUnknownReason, null);

  const wrongSeat = createPhaseTwoVision(context);
  wrongSeat.push(sample(1));
  wrongSeat.push(sample(200, { discardAnimation: { position: 'right', tile: '3m' } }));
  const incompatible = wrongSeat.push(sample(300, { ...options, melds: { bottom: [['3m', '4m', '5m']] } })).at(-1);
  assert.equal(incompatible.turn.precedingCall, null);
  assert.equal(incompatible.turn.precedingCallUnknownReason, 'unconfirmed-claim-source');

  const engine = createPhaseTwoVision(context);
  engine.push(sample(1));
  engine.push(sample(200, { discardAnimation: { position: 'right', tile: null } }));
  const unresolved = engine.push(sample(300, options)).at(-1);
  assert.equal(unresolved.turn.precedingCall, null);
  assert.equal(unresolved.turn.precedingCallUnknownReason, 'unknown-claimed-tile');
  const supported = engine.push(sample(350, { ...options, discardAnimation: { position: 'right', tile: 'P' } })).at(-1);
  assert.deepEqual(supported.turn.precedingCall, { type: 'pon', claimedTile: 'P', handTiles: ['P', 'P'] });
  const noLongerOwn = engine.push(sample(500, { ...options, activeSeat: 'right' })).at(-1);
  assert.equal(noLongerOwn.turn.precedingCall, null);
  assert.equal(engine.push(sample(800, options)).at(-1).turn.precedingCall, null);
  const offered = engine.push(sample(900, { ...options, actionPrompts: { visible: true, labels: ['聽'] } })).at(-1);
  assert.equal(offered.turn.declaredTenpai, null);
  assert.equal(offered.turn.declaredTenpaiUnknownReason, 'no-confirmed-declaration-marker');
});

test('a proven normal draw clears an ambiguous pre-existing meld, while a possible claim stays unknown', () => {
  const waiting = visibleHand.slice(0, 13);
  const melds = { bottom: [['P', 'P', 'P']] };
  const prior = { activeSeat: null, hand: waiting, melds, remainingTiles: 46 };
  const next = { activeSeat: 'bottom', hand: [...waiting, 'S'], melds, remainingTiles: 45 };
  const engine = createPhaseTwoVision(context);
  engine.push(sample(100, prior));
  const drawn = engine.push(sample(180, next)).at(-1);
  assert.equal(drawn.turn.canDiscard, true);
  assert.equal(drawn.turn.precedingCall, null);
  assert.equal(drawn.turn.precedingCallUnknownReason, null);

  const mismatches = [
    [next, { ...prior, actionPrompts: { visible: true } }],
    [{ ...next, remainingTiles: 46 }, prior],
    [{ ...next, hand: next.hand.with(3, '9p') }, prior],
    [{ ...next, melds: { bottom: [['E', 'E', 'E']] } }, prior],
  ];
  for (const [after, before] of mismatches) {
    const cold = createPhaseTwoVision(context);
    cold.push(sample(100, before));
    const unresolved = cold.push(sample(180, after)).at(-1);
    assert.equal(unresolved.turn.precedingCallUnknownReason, 'missing-prior-meld-count');
  }
  const stale = createPhaseTwoVision(context);
  stale.push(sample(100, prior));
  assert.equal(stale.push(sample(501, next)).at(-1).turn.precedingCallUnknownReason, 'missing-prior-meld-count');
});

const delivery = process.env.OPEN_MAHJONG_PHASE2_ROUND_ONE;
const actual = delivery && existsSync(localProfileInput(visionProfileFiles.templates));

function copyPixels(target, source, [x, y, width, height]) {
  for (let row = y; row < y + height; row++) {
    const start = (row * target.width + x) * 3;
    target.data.set(source.data.subarray(start, start + width * 3), start);
  }
}

function removeColor(frame, [x, y, width, height]) {
  for (let row = y; row < y + height; row++) {
    for (let column = x; column < x + width; column++) {
      const at = (row * frame.width + column) * 3;
      const grey = Math.round((frame.data[at] + frame.data[at + 1] + frame.data[at + 2]) / 3);
      frame.data[at] = frame.data[at + 1] = frame.data[at + 2] = grey;
    }
  }
}

async function readFrame(frameIndex, timeMs, seekIndex) {
  for await (const frame of decodeVideo(join(delivery, 'round.mp4'), { startMs: timeMs - 1, endMs: timeMs + 1, seekIndex })) {
    if (frame.frameIndex === frameIndex) return frame;
  }
  assert.fail(`Could not decode frozen clip frame ${frameIndex}.`);
}

async function verifyNativeCapture(frame, mayClick, { advisoryOnly = false, seconds = 3, slots = 17 } = {}) {
  const { width, height } = frame;
  const clicks = [];
  const live = createWindowsPhaseTwoLive({
    handle: 123, processId: 77, region: { x: 0, y: 0, width, height },
    worker: {
      async request(command) {
        if (command.op === 'capture') return { tickMs: 56000, rgb: Buffer.from(frame.data).toString('base64'),
          geometry: { width, height, processId: 77, foreground: true, version: 'recorded-pixels' } };
        assert.equal(command.op, 'click');
        clicks.push(command);
        return { x: command.x, y: command.y, tickMs: 56001 };
      },
      close() {},
    },
    now: () => 1000,
  });
  try {
    live.setAutoEnabled(true);
    const result = await live.tick();
    const table = result.messages.at(-1);
    assert.equal(result.blocked, null);
    assert.equal(table.turn.activeSeat, 'bottom');
    assert.equal(table.turn.countdownSeconds, seconds);
    assert.equal(table.state.seats[0].hand.length, slots);
    assert.equal(clicks.length, mayClick ? 1 : 0);
    assert.equal(table.turn.canDiscard, mayClick || advisoryOnly);
    assert.equal(Boolean(table.turn.advisoryOnly), advisoryOnly);
    if (advisoryOnly) assert.equal(table.turn.candidateSlots.length, slots);
    assert.equal(result.action?.performed, mayClick ? true : undefined);
    return table.state.actionPrompts;
  } finally {
    live.close();
  }
}

test('partial real-pixel claim and supplement trays suppress native clicks despite a complete own rack', { skip: !actual }, async () => {
  const clean = await readFrame(501, 8390.414);
  assert.deepEqual([clean.width, clean.height], [1150, 720]);
  assert.equal(await verifyNativeCapture(clean, true), null);
  const templates = [
    [1400, 23446.266, '碰'],
    [3503, 58665.907, '補聽'],
  ];
  for (const [frameIndex, timeMs, label] of templates) {
    const captured = await readFrame(frameIndex, timeMs);
    const tray = { ...clean, data: Buffer.from(clean.data) };
    copyPixels(tray, captured, [84, 426, 1005, 120]);
    // Preserve the independently witnessed own countdown under the test tray.
    copyPixels(tray, clean, [535, 430, 80, 82]);
    const full = await verifyNativeCapture(tray, false, { advisoryOnly: label === '補聽' });
    assert.ok(full.labels.includes(label), `${label} full tray`);
    for (const [name, mutate] of [
      ['covered row stripe', frame => copyPixels(frame, clean, [84, 426, 1005, 7])],
      ['covered cancel button', frame => copyPixels(frame, clean, [984, 465, 104, 49])],
      ['desaturated cancel button', frame => removeColor(frame, [984, 465, 104, 49])],
    ]) {
      const partial = { ...tray, data: Buffer.from(tray.data) };
      mutate(partial);
      const prompt = await verifyNativeCapture(partial, false);
      assert.equal(prompt?.visible, true, `${label} ${name}`);
      assert.equal(prompt.layout, null);
      assert.equal(prompt.labels, null);
      assert.ok(prompt.buttons.every(button => button.kind !== 'action'));
    }
  }
});

test('real ready-only and supplemental-ready trays allow advice only once all other actions are confirmed disabled',
  { skip: !actual }, async () => {
    const index = await buildVideoSeekIndex(join(delivery, 'round.mp4'));
    const times = videoPresentationTimes(index);
    for (const [frameIndex, expected] of [[2283, ['聽']], [2860, ['補聽']], [3489, ['補聽']]]) {
      const frame = await readFrame(frameIndex, times[frameIndex], index);
      const prompt = await verifyNativeCapture(frame, false, { advisoryOnly: true, seconds: 5, slots: 14 });
      assert.deepEqual(prompt.labels, expected);
    }
    for (const frameIndex of [2859, 3488]) {
      const frame = await readFrame(frameIndex, times[frameIndex], index);
      const prompt = await verifyNativeCapture(frame, false, { seconds: 5, slots: 14 });
      assert.equal(prompt.visible, true);
    }
  });

test('the briefly clear opening hand classifies the same after different observation sequences', { skip: !actual }, async () => {
  const media = join(delivery, 'round.mp4');
  let clear;
  for await (const frame of decodeVideo(media, { startMs: 8389, endMs: 8400 })) clear = frame;
  assert.ok(clear);
  assert.equal(clear.frameIndex, 501);
  const read = () => recognizePhaseTwoFrame(clear).handSlots.map(slot => slot.tile);
  const baseline = read();
  assert.equal(baseline.length, 17);
  assert.ok(baseline.every(Boolean));
  assert.deepEqual(baseline.slice(8, 14), ['6s', '6s', 'N', 'N', 'N', 'C']);
  const lastFrames = [];
  const holdouts = [];
  for await (const frame of decodeVideo(media, { startMs: 5950, endMs: 8400 })) {
    const observation = recognizePhaseTwoFrame(frame);
    if ([365, 498, 501].includes(frame.frameIndex)) holdouts.push(observation.handSlots.slice(8, 14).map(slot => slot.tile));
    if (frame.frameIndex >= 490) lastFrames.push(frame);
  }
  assert.deepEqual(holdouts, Array(3).fill(['6s', '6s', 'N', 'N', 'N', 'C']));
  assert.deepEqual(read(), baseline);
  for (const frame of lastFrames.toReversed()) recognizePhaseTwoFrame(frame);
  assert.deepEqual(read(), baseline);
});

test('real second turn holdout frames retain the four of bamboo before its neighbour is discarded', { skip: !actual }, async () => {
  const expected = '6m 6m 1p 3p 6p 7p 8p 1s 4s 6s 6s N N N P P 2p'.split(' ');
  const selectedFrames = [876, 922, 949];
  const checked = [];
  for await (const frame of decodeVideo(join(delivery, 'round.mp4'), { startMs: 14670, endMs: 15909 })) {
    if (!selectedFrames.includes(frame.frameIndex)) continue;
    const observation = recognizePhaseTwoFrame(frame);
    assert.equal(observation.state.activeSeat, 'bottom');
    assert.deepEqual(observation.handSlots.map(slot => slot.tile), expected);
    checked.push(frame.frameIndex);
  }
  assert.deepEqual(checked, selectedFrames);
});

test('real clip pixels expose hand slots at opening and cold mid-round attach with Phase 1 state fields', { skip: !actual }, async () => {
  const media = join(delivery, 'round.mp4');
  const withoutOwnFaces = state => ({ ...state, seats: state.seats.map((seat, index) => index === 0 ? { ...seat, hand: null } : seat),
    issues: state.issues.filter(issue => !issue.path.startsWith('/seats/0/hand')) });
  for (const [startMs, expectedSlots] of [[6020, 17], [38180, 14]]) {
    const engine = createPhaseTwoVision(context);
    let eligible = null;
    for await (const frame of decodeVideo(media, { startMs, endMs: startMs + 140, sampleIntervalMs: 0 })) {
      const observation = recognizePhaseTwoFrame(frame);
      const previousInterface = recognizeFrame(frame);
      assert.equal(previousInterface.handSlots, undefined);
      assert.deepEqual(withoutOwnFaces(observation.state), withoutOwnFaces(previousInterface.state));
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
  const engine = createPhaseTwoVision(context);
  let firstOwn = null;
  for await (const frame of decodeVideo(media, { startMs: 36000, endMs: 38400, sampleIntervalMs: 100 })) {
    const table = engine.push({
      source: frame, observedAtMs: frame.timeMs, availableAtMs: frame.timeMs + 15,
      geometry: frameGeometry, observation: recognizePhaseTwoFrame(frame),
    }).at(-1);
    if (table.turn.canDiscard) { firstOwn = table; break; }
  }
  assert.ok(firstOwn);
  assert.equal(firstOwn.turn.precedingCall, null);
  assert.equal(firstOwn.turn.precedingCallUnknownReason, null);
});

test('first-round cold join during the preceding discard recognizes a normal draw in the short fourth window', { skip: !actual }, async () => {
  const observations = new Map();
  for await (const frame of decodeVideo(join(delivery, 'round.mp4'), { startMs: 37865, endMs: 38184 })) {
    if (![2261, 2271, 2274, 2278, 2280].includes(frame.frameIndex)) continue;
    observations.set(frame.frameIndex, { source: frame, observedAtMs: frame.timeMs, availableAtMs: frame.timeMs + 10,
      geometry: frameGeometry, observation: recognizePhaseTwoFrame(frame) });
  }
  for (const samples of [[2271, 2274, 2278], [2261, 2280]]) {
    const engine = createPhaseTwoVision(context);
    let table;
    for (const index of samples) {
      assert.ok(observations.has(index));
      table = engine.push(observations.get(index)).at(-1);
    }
    assert.equal(table.turn.canDiscard, true);
    assert.equal(table.turn.precedingCallUnknownReason, null);
    assert.equal(table.turn.candidateSlots.at(-1).tile, 'S');
  }
});

test('first-round live observations match the discard and settlement oracle without reading its future', { skip: !actual }, async () => {
  const oracle = JSON.parse(readFileSync(new URL('../fixtures/phase-two-round-one.json', import.meta.url), 'utf8'));
  const engine = createPhaseTwoVision(context);
  const discards = new Map();
  const results = [];
  const gaps = [];
  const measuredTurns = new Map();
  const observedPon = [];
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
      if (message.type === 'table' && message.turn.canDiscard && message.turn.candidateSlots.every(slot => slot.tile !== null)) {
        const window = oracle.discardWindows.find(({ startFrame, endFrame }) => frame.frameIndex >= startFrame && frame.frameIndex < endFrame);
        if (window) measuredTurns.set(window.id, message.turnId);
      }
      if (message.type === 'table' && message.turn.precedingCall?.type === 'pon') observedPon.push(message);
    }
  }
  assert.deepEqual([...measuredTurns.keys()], oracle.discardWindows.map(window => window.id));
  assert.equal(new Set(measuredTurns.values()).size, oracle.discardWindows.length);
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
  assert.ok(observedPon.length > 0);
  assert.deepEqual(observedPon[0].turn.precedingCall, { type: 'pon', claimedTile: 'P', handTiles: ['P', 'P'] });
  assert.ok(observedPon[0].source.timeMs >= 24367 && observedPon.at(-1).source.timeMs < 25500);
  const [, , end] = oracle.cases.resultAfterGap.observations;
  assert.ok(gaps.some(message => message.gap.status === 'open' && message.source.timeMs > 77000 &&
    message.source.timeMs < end.source.timeMs));
  assert.equal(new Set(results.map(message => message.settlement.id)).size, oracle.cases.resultAfterGap.expectedSettlementCount);
  assert.equal(results[0].settlement.selfResult, null);
  assert.equal(results[0].settlement.outcome, end.outcome);
  assert.equal(results.at(-1).settlement.selfResult, 'win');
  assert.ok(results.at(-1).source.timeMs > results[0].source.timeMs);
});

test('confirmed practice river history emits the first witnessed discard after a capture gap', () => {
  const engine = createPhaseTwoVision(context);
  const first = { position: 'top', tile: '3p' };
  const next = { position: 'left', tile: '8m' };
  const seen = (time, confirmedVisibleDiscards) => {
    const frame = sample(time, { rows: [[], [], ['3p'], []], remainingTiles: 40 });
    frame.observation.signals = { confirmedVisibleDiscards };
    return engine.push(frame).filter(event => event.type === 'discard');
  };
  seen(100, []);
  assert.deepEqual(seen(200, [first]).map(event => event.discard.tile), ['3p']);
  engine.push(sample(300, { observation: 'unknown' }));
  assert.deepEqual(seen(400, [first, next]).map(event => event.discard.tile), ['8m']);
  assert.deepEqual(seen(500, [first, next]), []);
});
