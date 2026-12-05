import { phaseTwoAdviceDeadline, readPhaseTwoDecision } from '../phase2/phase2-contract.mjs';
import { createOpponentWaitTracker } from '../phase2/phase2-opponent-waits.mjs';
import { createWindowsEventTimeline } from '../phase2/windows-event-timeline.mjs';
import { createPracticeSeatActivity } from './practice-seat-activity.mjs';
import { practiceClaimAdvice } from './practice-claim-advice.mjs';
import { createHandAnalyzer, tileCounts } from '../phase2/phase2-hand-efficiency.mjs';

const positions = ['bottom', 'left', 'top', 'right'];
const winds = { E: '東', S: '南', W: '西', N: '北', C: '中', F: '發', P: '白板' };
const controls = {
  'open-table': '開桌', start: '開始', pass: '過', chi: '吃', peng: '碰', kong: '槓',
  hu: '胡', ting: '聽牌', 'cancel-ting': '取消聽牌', 'chi-option': '選擇吃牌組合', back: '返回', 'next-round': '打下一局',
};
const rectangle = box => {
  const { x, y, width, height } = box ?? {};
  return [x, y, width, height].every(Number.isSafeInteger) ? [x, y, width, height] : null;
};
const tileName = tile => tile ? winds[tile] ?? tile[0] + ({ m: '萬', p: '筒', s: '條' }[tile[1]] ?? '') : '未知牌';
const actionName = action => action.control ? controls[action.control] ?? action.control : '打出' + tileName(action.tile);

export function practiceSeatName(position, turnDirection) {
  if (position === 'bottom') return '我';
  if (position === 'top') return '對家';
  if (position === 'left' || position === 'right') {
    return position === (turnDirection === 'clockwise' ? 'left' : 'right') ? '下家' : '上家';
  }
  return '未知座位';
}

function timelineLabel(event, turnDirection) {
  const name = practiceSeatName(event.position, turnDirection);
  switch (event.type) {
    case 'capture': return [event.status === 'live' ? '牌桌已辨識' : '暫停辨識', event.reason];
    case 'round-start': return ['讀到新局', event.roundId];
    case 'active-seat': return ['輪到' + name, null];
    case 'countdown': return [name + '倒數 ' + event.countdownSeconds + ' 秒', null];
    case 'wall-count': return ['牌牆剩餘 ' + event.remainingTiles + ' 張', null];
    case 'river-evidence': return [name + '牌河 ' + event.knownCount + ' 張', event.tiles.map(tileName).join('、')];
    case 'meld': return [name + '副露 ' + event.count + ' 組', null];
    case 'discard': return [name + (event.refinement ? '捨牌補讀 ' : '捨牌 ') + tileName(event.tile), event.evidence];
    case 'gap': return [event.status === 'open' ? '畫面證據中斷' : '畫面證據恢復', null];
    case 'settlement': return [event.outcome === 'draw' ? '流局結算' : '胡牌結算', null];
    default: return [event.type, null];
  }
}

function groupsFor(report) {
  const basis = report?.waitGroups?.basis ?? 'unknown';
  const groups = (report?.waitGroups?.groups ?? []).map(({ id, tiles, share }) => ({ id, tiles, probability: share }));
  return { groups, status: basis, basis, evidenceCount: report?.evidenceCount ?? 0 };
}

function normalizedDecision(table, decision) {
  if (!decision) return null;
  readPhaseTwoDecision(decision, table);
  const slots = new Map(table.turn.candidateSlots.map(slot => [slot.id, slot]));
  return { ...decision, eligible: table.turn.canDiscard === true,
    candidates: decision.candidates.map(candidate => ({ ...candidate, tile: slots.get(candidate.slotId).tile,
      bounds: slots.get(candidate.slotId).bounds,
      waits: candidate.offense?.shanten === 0
        ? candidate.offense.improvements.filter(item => item.shanten === -1).map(({ tile, remaining }) => ({ tile, remaining }))
        : candidate.offense?.shanten == null ? null : [] })),
  };
}

function recommendedCandidate(decision) {
  return decision?.candidates.find(candidate => candidate.slotId === decision.recommendedSlotId &&
    candidate.legal === 'valid' && candidate.tile);
}

function hasVisibleEffect(pending, observation) {
  const { action, family, meldCount, roundId, frameIndex } = pending;
  const { view, table, events, frame } = observation;
  if (frame.frameIndex <= frameIndex) return false;
  if (!action.control) return events.some(event => event.type === 'discard' && event.source.frameIndex > frameIndex &&
    event.roundId === roundId && event.discard?.position === 'bottom' && event.discard.tile === action.tile);
  switch (action.control) {
    case 'open-table': case 'next-round': return family !== view.family && view.family === 'start';
    case 'start': return family !== view.family && view.family === 'table';
    case 'back': return family === 'variants' && view.family === 'claim';
    case 'pass': return ['claim', 'win-choice', 'variants'].includes(family) && view.family === 'table';
    case 'chi': return view.family === 'variants' || increasedMeldCount(table, meldCount);
    case 'peng': case 'kong': case 'chi-option': return increasedMeldCount(table, meldCount);
    case 'hu': return table.state.settlement?.outcome === 'win' && table.state.settlement?.winner === 'bottom';
    case 'ting': return view.controls?.some(control => control.action === 'cancel-ting' && control.state === 'enabled') === true;
    case 'cancel-ting': return view.family === 'table' && !view.controls?.some(control => control.action === 'cancel-ting');
    default: return false;
  }
}

function increasedMeldCount(table, before) {
  const current = table.state.seats.find(seat => seat.position === 'bottom')?.melds?.length;
  return Number.isInteger(before) && Number.isInteger(current) && current > before;
}

function observeOwnRackChange(pending, { frame, table, view }) {
  const own = table.state.seats.find(seat => seat.position === 'bottom');
  const { action, rack, meldCount } = pending;
  const remaining = own?.hand;
  const index = rack?.indexOf(action.tile) ?? -1;
  const collectsStableRack = !action.control && view.family === 'table' && table.roundId === pending.roundId &&
    !table.turn.canDiscard && Number.isInteger(meldCount) && own?.melds?.length === meldCount && index >= 0 &&
    rack.every(Boolean) && remaining?.every(Boolean) && remaining.length === rack.length - 1 &&
    JSON.stringify(remaining.toSorted()) === JSON.stringify(rack.toSpliced(index, 1).sort());
  const firstFrameIndex = pending.rackFrameIndex;
  pending.rackFrameIndex = collectsStableRack ? frame.frameIndex : null;
  if (collectsStableRack && firstFrameIndex === frame.frameIndex - 1)
    return { kind: 'own-rack-delta', tile: action.tile, firstFrameIndex };
  return null;
}

export function createPracticeDisplayModel({ now = () => performance.now(), calibrationModel } = {}) {
  const handAnalyzer = createHandAnalyzer();
  let openingRound;
  let claimKey = null;
  let claimAdvice = null;
  const waits = createOpponentWaitTracker({ calibrationModel });
  const tableTimeline = createWindowsEventTimeline({ captureGraceMs: 1000 });
  const seatActivity = createPracticeSeatActivity();
  const publishedCalls = new Set();
  let lastPrompt;
  const history = [];
  let cursor = 0;
  let sourceStart = null;
  let latestObservation = null;
  let lastSourceTime = -1;
  let forecast = null;
  let priorTurn = null;
  const advisedTurns = new Set();
  let currentDecision = null;
  let lastTurnAdvice = null;
  let lastTurnCutoff = null;
  let actionState = null;
  let pending = null;
  let blockedReason = null;
  let mode = 'attached';
  let autoEnabled = false;

  function add(type, timeMs, frameIndex, label, detail = null, evidence = {}) {
    history.push({ id: history.length + 1, type, timeMs, frameIndex, label, detail,
      roundId: latestObservation?.table.roundId ?? null, turnId: latestObservation?.table.turnId ?? null, ...evidence });
  }

  function projection(at = now()) {
    const { frame, table, view, previewDecision, ownDraw, roundStartObserved, observedOwnTurns } = latestObservation ?? {};
    const currentFrame = !blockedReason && frame?.geometry?.foreground ? frame : null;
    const previewFrame = currentFrame ?? (blockedReason === 'window-not-foreground' && view?.board ? frame : null);
    const state = previewFrame ? table.state : null;
    const nextClaimKey = state && ['claim', 'win-choice', 'variants'].includes(view?.family)
      ? JSON.stringify([table.roundId, view.family, state.activeSeat, ownDraw, view.controls.map(({ action, label, state }) => [action, label, state]),
        state.visibleRiverFaces, state.seats.map(({ hand, melds, discards }) => [hand, melds, discards])]) : null;
    if (nextClaimKey !== claimKey) {
      claimKey = nextClaimKey;
      claimAdvice = nextClaimKey ? practiceClaimAdvice(view, state, handAnalyzer, ownDraw) : null;
    }
    const time = Math.max(0, sourceStart === null ? 0 : at - sourceStart, lastSourceTime);
    lastSourceTime = time;
    const cutoff = currentFrame ? phaseTwoAdviceDeadline(table) : null;
    const awaitingSameWindow = pending && pending.roundId === table?.roundId && pending.turnId === table?.turnId;
    const decision = currentFrame && cutoff !== null && at < cutoff && !awaitingSameWindow
      ? currentDecision : null;
    const slots = table?.turn.candidateSlots;
    const lastPreviewDecision = !decision && lastTurnAdvice && !awaitingSameWindow &&
      view?.family === 'table' && state?.activeSeat === 'bottom' && state.discardAnimation?.position !== 'bottom' &&
      lastTurnAdvice.turnId === table.turnId && lastTurnAdvice.roundId === table.roundId &&
      (!slots?.length || lastTurnAdvice.candidates.length === slots.length &&
        lastTurnAdvice.candidates.every((earlier, index) => slots[index].id === earlier.slotId &&
          (!slots[index].tile || !earlier.tile || slots[index].tile === earlier.tile)))
      ? lastTurnAdvice : !recommendedCandidate(decision) && !awaitingSameWindow && previewFrame &&
        previewDecision?.recommendedSlotId ? previewDecision : null;
    let adviceState = 'unknown';
    if (blockedReason) adviceState = 'blocked';
    else if (view?.family === 'settlement') adviceState = 'settlement';
    else if (awaitingSameWindow || ['claim', 'win-choice', 'variants'].includes(view?.family)) adviceState = 'waiting-action';
    else if (state?.observation !== 'table') adviceState = 'waiting-table';
    else if (state.activeSeat !== 'bottom') adviceState = 'waiting-turn';
    else if (cutoff !== null && at >= cutoff || lastPreviewDecision && lastTurnCutoff !== null && at >= lastTurnCutoff)
      adviceState = lastPreviewDecision ? 'expired' : 'expired-without-advice';
    else if (recommendedCandidate(decision)) adviceState = 'ready';
    else if (!table.turn.canDiscard || table.turn.candidateSlots?.some(slot => !slot.tile)) adviceState = 'waiting-rack';
    return {
      mode, autoEnabled, status: blockedReason ? 'paused' : state?.observation ?? 'waiting', blockedReason,
      runId: table?.runId ?? null, matchId: table?.matchId ?? null,
      sourceTimeMs: time, frameTimeMs: previewFrame ? table.source.timeMs : null,
      roundScope: table?.roundId ? { startObserved: roundStartObserved === true, ownTurns: observedOwnTurns ?? 0 } : null,
      frameIndex: previewFrame?.frameIndex ?? null, roundId: table?.roundId ?? null, turnId: table?.turnId ?? null,
      availableAt: new Date(performance.timeOrigin + at).toISOString(),
      width: previewFrame?.width ?? null, height: previewFrame?.height ?? null,
      turnDirection: state?.turnDirection ?? null,
      activeSeat: state?.activeSeat ?? null, adviceState, claimAdvice,
      remainingTiles: state?.remainingTiles ?? null,
      visibleRiverFaces: state?.visibleRiverFaces ?? null,
      board: previewFrame ? rectangle(view.board) : null, geometryVersion: previewFrame?.geometry.version ?? null,
      remainingMs: decision && cutoff !== Infinity ? Math.max(0, cutoff - at) : null,
      seats: positions.map(position => {
        const seat = state?.seats.find(item => item.position === position);
        const concealed = position === 'bottom' && Array.isArray(seat?.hand) && tileCounts(seat.hand);
        const meldCount = seat?.melds?.length ?? (seat?.hand?.length >= 16 ? 0 : null);
        const shanten = concealed && meldCount !== null && [16, 17].includes(seat.hand.length + 3 * meldCount)
          ? handAnalyzer.analyzeCounts(concealed, meldCount).shanten : null;
        const assessed = state?.observation === 'table' && forecast?.roundId === table.roundId
          ? forecast.seats.find(item => item.position === position) : null;
        return { position, hand: seat?.hand ?? null, shanten, melds: seat?.melds ?? null,
          discardCount: seat?.discards?.length ?? null, activity: seatActivity.rows(position), ...groupsFor(assessed) };
      }),
      publicView: groupsFor(state?.observation === 'table' && forecast?.roundId === table.roundId ? forecast.selfRead : null),
      decision, lastPreviewDecision, action: actionState, events: [...history].reverse(),
    };
  }

  function observe(observation) {
    latestObservation = observation;
    const { frame, events, table, decision, view } = observation;
    sourceStart ??= frame.observedAtMs - table.source.timeMs;
    blockedReason = frame.geometry.foreground ? null : 'window-not-foreground';
    seatActivity.observe(observation);
    tableTimeline.observe(events, blockedReason);
    const recordOpeningHand = () => {
      if (openingRound !== table.roundId || observation.roundStartObserved !== true ||
          blockedReason || table.state.observation !== 'table') return;
      if (events.some(event => event.type === 'discard' || (event.type === 'gap' && event.gap?.status === 'open')) ||
          table.state.visibleRiverFaces?.length || seatActivity.rows('bottom').length) {
        openingRound = undefined;
        return;
      }
      const hand = table.state.seats.find(seat => seat.position === 'bottom')?.hand;
      if (!Array.isArray(hand) || ![16, 17].includes(hand.length) || !hand.every(Boolean)) return;
      const counts = tileCounts(hand);
      if (!counts) return;
      const shanten = handAnalyzer.analyzeCounts(counts, 0).shanten;
      const stage = shanten === 0 ? '聽牌' : shanten < 0 ? '已成和牌' : shanten + ' 進聽';
      add('opening-hand', table.source.timeMs, frame.frameIndex, '本人起手牌',
        hand.map(tileName).join('、') + ' · ' + stage,
        { position: 'bottom', tiles: [...hand], shanten });
      openingRound = undefined;
    };
    recordOpeningHand();
    while (cursor < tableTimeline.latest()) {
      const change = tableTimeline.read(cursor);
      for (const event of change.events) {
        const [label, detail] = timelineLabel(event, table.state.turnDirection);
        const evidence = event.type === 'discard'
          ? { activityId: 'discard/' + event.id, position: event.position, tiles: [event.tile], action: 'discard' }
          : {};
        add(event.type, event.timeMs ?? table.source.timeMs, event.frameIndex ?? frame.frameIndex, label, detail, evidence);
        if (event.type === 'round-start') {
          openingRound = event.roundId;
          recordOpeningHand();
        }
      }
      cursor += change.events.length;
    }
    const calls = positions.flatMap(position => seatActivity.rows(position)).filter(action =>
      ['chi', 'peng', 'kong', 'pass'].includes(action.kind) && action.timeMs !== null && !publishedCalls.has(action.id));
    for (const action of calls.sort((left, right) => left.timeMs - right.timeMs)) {
      publishedCalls.add(action.id);
      const name = practiceSeatName(action.position, table.state.turnDirection);
      const kongLabel = { added: '補槓', concealed: '暗槓', exposed: '明槓' }[action.kongKind];
      const faces = action.kongKind === 'concealed' && action.tiles.every(tile => tile === null)
        ? '牌面未知' : action.tiles.map(tileName).join('、');
      add(action.kind === 'pass' ? 'pass-action' : 'meld-action', action.timeMs, frame.frameIndex,
        name + (action.kind === 'pass' ? '未吃' : kongLabel ?? controls[action.kind]) + ' ' + faces, null,
        { activityId: action.id, position: action.position, tiles: action.tiles, action: action.kind,
          ...(action.kongKind && { kongKind: action.kongKind }) });
    }
    const options = ['claim', 'win-choice', 'variants'].includes(view?.family)
      ? view.controls.filter(control => control.state === 'enabled' && control.label).map(({ action, label }) => ({ action, label })) : [];
    const promptKey = options.length ? JSON.stringify([table.roundId, view.family, table.state.visibleRiverFaces?.length,
      table.state.visibleRiverFaces?.at(-1), options]) : null;
    if (promptKey && promptKey !== lastPrompt) {
      add('claim-prompt', table.source.timeMs, frame.frameIndex, '進牌選項',
        options.map(option => option.label).join('、'), { options });
    }
    if (table.state.observation !== 'unknown') lastPrompt = promptKey;

    for (const event of events) {
      const updated = waits.observe(event);
      if (updated) forecast = updated;
    }

    if (pending) {
      const expired = table.source.timeMs > pending.timeMs + 5000;
      const visible = !expired && hasVisibleEffect(pending, observation);
      const evidence = !visible && !expired ? observeOwnRackChange(pending, observation) : null;
      if (visible || evidence) {
        actionState = { ...actionState, status: 'confirmed' };
        add('action-confirmed', table.source.timeMs, frame.frameIndex, '畫面確認 · ' + actionState.label, null,
          { actionId: pending.action.intentId, ...(evidence && { evidence }) });
        pending = null;
      } else if (expired) {
        actionState = { ...actionState, status: 'unknown' };
        add('action-unknown', table.source.timeMs, frame.frameIndex, '未取得操作的後續畫面', null,
          { actionId: pending.action.intentId });
        pending = null;
      }
    }
    const ownDiscardNow = events.some(event => event.type === 'discard' && event.discard?.position === 'bottom' &&
      !event.discard.refinement && event.source.frameIndex === frame.frameIndex);
    if (table.turnId !== priorTurn || ownDiscardNow) {
      if (!pending && table.turnId !== priorTurn) actionState = null;
      priorTurn = table.turnId;
      lastTurnAdvice = null;
      lastTurnCutoff = null;
    }
    currentDecision = ownDiscardNow ? null : normalizedDecision(table, decision);
    const recommended = recommendedCandidate(currentDecision);
    if (recommended) {
      lastTurnAdvice = currentDecision;
      lastTurnCutoff = phaseTwoAdviceDeadline(table);
    }
    if (recommended && !advisedTurns.has(table.turnId)) {
      advisedTurns.add(table.turnId);
      const recommendedIds = decision.recommendationGroups?.overall ?? [];
      const namedTiles = [...new Set(currentDecision.candidates.filter(candidate => candidate.legal === 'valid' &&
        candidate.tile && recommendedIds.includes(candidate.slotId))
        .map(candidate => tileName(candidate.tile)))];
      const label = namedTiles.length > 1 ? '並列推薦 · ' + namedTiles.join('、') : '總推薦 · ' + tileName(recommended.tile);
      add('advice', decision.computedAtMs - sourceStart, frame.frameIndex, label,
        recommended.reasons?.[0] ?? null, { slotId: decision.recommendedSlotId });
    }
    return projection();
  }

  function recordAction(action) {
    if (!action?.intentId || !latestObservation) return projection();
    const { frame, table, view } = latestObservation;
    const label = actionName(action);
    const status = action.performed === true ? 'sent' : action.inputStatus ?? 'unknown';
    actionState = { label, status, id: action.intentId, reason: action.reason ?? null };
    const timeMs = now() - sourceStart;
    add(status === 'sent' ? 'action-sent' : 'action-held', timeMs, frame.frameIndex,
      (status === 'sent' ? 'Windows 已送出 · ' : 'Windows 操作暫停 · ') + label, action.reason ?? null,
      { actionId: action.intentId });
    currentDecision = status === 'sent' ? null : currentDecision;
    if (status === 'sent') lastTurnAdvice = null;
    if (status === 'sent') {
      const own = table.state.seats.find(seat => seat.position === 'bottom');
      pending = { action, frameIndex: frame.frameIndex, timeMs, family: view.family, roundId: table.roundId, turnId: table.turnId,
        meldCount: own?.melds?.length, rack: own?.hand ?? null, rackFrameIndex: null };
    }
    return projection();
  }

  function block(reason) {
    if (reason !== blockedReason) add('capture-gap', Math.max(0, now() - (sourceStart ?? now())), null, '畫面暫停', reason);
    blockedReason = reason;
    seatActivity.interrupt();
    currentDecision = null;
    return projection();
  }

  return { observe, recordAction, block, snapshot: projection,
    resetAdvice() {
      currentDecision = lastTurnAdvice = lastTurnCutoff = null;
      if (priorTurn) advisedTurns.delete(priorTurn);
    },
    setMode(value) {
      if (!['attached', 'side'].includes(value)) throw new Error('Unknown display mode.');
      mode = value;
      return projection();
    },
    setAutoEnabled(value) {
      autoEnabled = value === true;
      return projection();
    },
  };
}
