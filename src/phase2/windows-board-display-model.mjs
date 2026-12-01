import { captureBlockLabel, describeLiveEvent } from '../../web/windows/live-events.mjs';

const positions = ['bottom', 'left', 'top', 'right'];
const honors = { E: '東風', S: '南風', W: '西風', N: '北風', C: '紅中', F: '發財', P: '白板' };
const suits = { m: '萬', p: '筒', s: '條' };
const tileLabel = tile => honors[tile] ?? (suits[tile?.[1]] ? tile[0] + suits[tile[1]] : '未知牌');

function waitGroups(report) {
  const basis = report?.waitGroups?.basis ?? 'unknown';
  const groups = (report?.waitGroups?.groups ?? []).map(({ id, tiles, share }) => ({ id, tiles, probability: share }));
  return { basis, status: basis, evidenceCount: report?.evidenceCount ?? 0, groups };
}

function insidePreview(bounds, preview) {
  if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isSafeInteger)) return false;
  const [x, y, width, height] = bounds;
  return x >= 0 && y >= 0 && width > 0 && height > 0 && x + width <= preview.width && y + height <= preview.height;
}

function displayedDecision(decision, table, preview) {
  if (!decision || !preview || !Array.isArray(table?.turn?.candidateSlots) || !Array.isArray(decision.candidates) ||
      decision.sourceFrameIndex !== table.source?.frameIndex || decision.geometryVersion !== table.geometry?.version) return null;
  const slots = new Map(table.turn.candidateSlots.map(slot => [slot.id, slot]));
  return { ...decision, eligible: table.turn.canDiscard === true, candidates: decision.candidates.map(candidate => {
    const slot = slots.get(candidate.slotId);
    const offense = candidate.offense;
    const waits = offense?.shanten === 0 && Array.isArray(offense.improvements)
      ? offense.improvements.filter(item => item.shanten === -1).map(({ tile, remaining }) => ({ tile, remaining }))
      : Number.isFinite(offense?.shanten) && offense.shanten !== 0 ? [] : null;
    return { ...candidate, tile: slot?.tile ?? null,
      bounds: insidePreview(slot?.bounds, preview) ? slot.bounds : null, waits };
  }) };
}

function displayEvents(events) {
  return events.toSorted((a, b) => b.seq - a.seq).map(event => {
    const { label, detail = null } = describeLiveEvent(event, tileLabel);
    return { id: event.seq, sequence: event.seq, type: event.type, timeMs: event.timeMs ?? null,
      frameIndex: event.frameIndex ?? null, label, detail };
  });
}

export function windowsBoardDisplayModel(snapshot, { table = null, events = [], canReselect = false, styles = [] } = {}) {
  const { status, overlay, strategy, preview, lastAction, blocked, revision } = snapshot;
  const controller = snapshot.controller === true;
  const paused = snapshot.paused === true;
  const selecting = status === 'selecting';
  const journalFailed = snapshot.journalFailed === true;
  const observing = status === 'live' && !paused;
  const observation = snapshot.observation ?? table?.state?.observation;
  const frame = observing ? preview ?? null : null;
  const current = frame ? table : null;
  const decision = displayedDecision(snapshot.decision, current, frame);
  const waits = snapshot.opponentWaits;
  const forecast = observation === 'table' && current && waits?.runId === current.runId &&
    waits?.matchId === current.matchId && waits?.roundId === current.roundId ? waits : null;
  const targetSelectionStatus = selecting ? 'selecting' : snapshot.selectionNotice ?? null;
  return {
    mode: 'attached', revision,
    status: observing ? ['table', 'settlement'].includes(observation) ? observation : 'observing'
      : selecting || paused || status === 'blocked' ? 'paused' : status === 'closed' ? 'stopped' : 'waiting',
    blockedReason: blocked ? captureBlockLabel(blocked) : null,
    autoEnabled: controller && snapshot.armed === true,
    autoAllowed: controller && observing && !journalFailed,
    autoHint: !controller ? '另一個分頁正在控制。' : journalFailed ? '事件紀錄無法寫入，請重新啟動並使用可寫入的紀錄檔。' : null,
    captureControls: controller ? { paused, selecting, hasTarget: true, targetSelectionStatus, canReselect } : null,
    windowsControls: { status, controller, paused, observing, selecting, canReselect, journalFailed,
      clickMode: snapshot.clickMode ?? 'pointer', overlay: overlay ?? null, strategy: strategy ?? null, styles,
      foreground: snapshot.foreground === true, refusal: snapshot.refusal ?? null,
      activeSeat: current?.state?.activeSeat ?? null, countdownSeconds: current?.state?.countdownSeconds ?? null,
      lastResult: snapshot.lastResult ?? null, boardEvidence: snapshot.boardEvidence ?? null },
    runId: current?.runId ?? null, matchId: current?.matchId ?? null,
    roundId: current?.roundId ?? null, turnId: current?.turnId ?? null,
    sourceTimeMs: current?.source?.timeMs ?? null, frameTimeMs: current?.source?.timeMs ?? null,
    frameIndex: frame?.index ?? null, preview: frame,
    width: frame?.width ?? null, height: frame?.height ?? null,
    board: frame ? [0, 0, frame.width, frame.height] : null,
    geometryVersion: current?.geometry?.version ?? null, turnDirection: current?.state?.turnDirection ?? null,
    remainingMs: decision && Number.isFinite(snapshot.validMs) ? Math.max(0, snapshot.validMs) : null,
    seats: positions.map(position => {
      const seat = current?.state?.seats?.find(item => item.position === position);
      const report = forecast?.seats?.find(item => item.position === position);
      return { position, hand: seat?.hand ?? null, melds: seat?.melds ?? null,
        discardCount: seat?.discards?.length ?? null, ...waitGroups(report) };
    }),
    publicView: waitGroups(forecast?.selfRead),
    decision, events: displayEvents(events),
    action: lastAction ? { label: '打出' + tileLabel(lastAction.tile),
      status: lastAction.performed ? 'sent' : lastAction.inputStatus ?? 'unknown',
      id: lastAction.intentId ?? null, reason: lastAction.reason ?? null } : null,
  };
}
