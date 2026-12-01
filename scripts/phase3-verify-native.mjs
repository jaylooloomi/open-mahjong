import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { readPracticeActiveSeat } from '../src/phase3/practice-board.mjs';
import { practiceControlGuardRegions, practiceDiscardGuardRegions } from '../src/phase3/practice-pixel-guard.mjs';
import { parseNdjson } from './verify-local-table-log.mjs';

const tileFaces = [...'smp'].flatMap(suit => Array.from({ length: 9 }, (_, rank) => `${rank + 1}${suit}`))
  .concat([...'ESWNFCP']);
const seatNames = ['bottom', 'right', 'top', 'left'];
const controlLabels = {
  'open-table': ['我要打麻將！'], start: ['開始'], pass: ['過', '不，我還能更大...'],
  chi: ['吃'], peng: ['碰'], kong: ['槓'], hu: ['胡', '自摸', '胡了！'], ting: ['聽牌'],
  'cancel-ting': ['取消聽牌'], back: ['返回', '取消'], 'next-round': ['打下一局'],
};
const knownButtonLabels = new Set(Object.values(controlLabels).flat());
const safeRefusals = new Set([
  'cancelled', 'click-deadline-passed', 'click-frame-pixels-changed', 'click-target-not-current',
  'window-click-not-delivered', 'window-click-target-unavailable', 'mouse-button-in-use',
  'capture-region-occluded', 'capture-region-not-on-one-monitor', 'window-hidden-or-minimized',
  'window-identity-changed', 'overlay-hide-not-presented', 'overlay-still-visible',
  'overlay-pixels-still-present', 'capture-monitor-scale-unavailable', 'virtual-desktop-unavailable',
  'window-client-unavailable', 'capture-region-reselection-required',
]);
const browserClickLagMs = 600;
const adviceLimitMs = 5000;
const effectLagMs = 5000;
const cursorMaximumGapMs = 500;
const coordinateTolerance = 2.5;
const nonempty = value => typeof value === 'string' && value.length > 0;
const integer = value => Number.isSafeInteger(value);
const seat = value => integer(value) && value >= 0 && value <= 3;
const atMs = value => integer(value) ? value : Date.parse(value);
const rectangle = value => Array.isArray(value) && value.length === 4 && value.every(integer) &&
  value[0] >= 0 && value[1] >= 0 && value[2] > 0 && value[3] > 0;
const pair = value => Array.isArray(value) && value.length === 2 && value.every(Number.isFinite);
const samePoint = (value, x, y) => value?.x === x && value?.y === y;
const sameTurn = (a, b) => a.round === b.round && a.turn === b.turn;
const isImagePath = value => typeof value === 'string' && /^frames\/\d+\.ppm$/u.test(value);
const tileFromLog = value => tileFaces[typeof value === 'string' && /^\d+$/u.test(value) ? Number(value) : value];

function framePixels(frame, images) {
  const { width, height } = frame?.source ?? {};
  if (![width, height].every(side => integer(side) && side > 0) || !isImagePath(frame.image)) return null;
  const bytes = images.get(frame.image);
  if (!Buffer.isBuffer(bytes) || createHash('sha256').update(bytes).digest('hex') !== frame.sha256) return null;
  const header = Buffer.from(`P6\n${width} ${height}\n255\n`);
  const rgb = bytes.subarray(header.length);
  return bytes.subarray(0, header.length).equals(header) && rgb.length === width * height * 3 ? rgb : null;
}

function validFrame(record, intent, action, images) {
  const { frame } = record;
  const region = intent.window?.region;
  const geometry = frame?.source;
  if (!region || !geometry?.foreground || !integer(intent.window.handle) || intent.window.handle === 0 ||
      !integer(geometry.processId) || geometry.processId < 1 || geometry.processId !== intent.window.processId ||
      !nonempty(geometry.version) || geometry.version !== intent.window.geometryVersion ||
      geometry.version !== action.geometryVersion || geometry.width !== region.width ||
      geometry.height !== region.height || !integer(geometry.left) || !integer(geometry.top) ||
      !rectangle([region.x, region.y, region.width, region.height]) || frame.index !== action.frameIndex ||
      frame.index !== intent.frameIndex || !integer(frame.index) || frame.index < 0 ||
      !rectangle(frame.board) || !isImagePath(frame.image) || !rectangle(intent.bounds)) return false;

  const [x, y, width, height] = intent.bounds;
  const [boardX, boardY, boardWidth, boardHeight] = frame.board;
  const clientX = x + Math.floor(width / 2);
  const clientY = y + Math.floor(height / 2);
  const screenX = geometry.left + clientX;
  const screenY = geometry.top + clientY;
  if (x < boardX || y < boardY || x + width > boardX + boardWidth || y + height > boardY + boardHeight ||
      boardX + boardWidth > geometry.width || boardY + boardHeight > geometry.height ||
      !samePoint(intent.clientPoint, clientX, clientY) || !samePoint(intent.screenPoint, screenX, screenY) ||
      !samePoint(action.screenPoint, screenX, screenY)) return false;

  const rgb = framePixels(frame, images);
  if (!rgb || createHash('sha256').update(rgb).digest('base64') !== intent.rgbSha256Base64) return false;
  if (intent.pixelGuard === undefined) return action.pixelGuardRgbSha256Base64 === undefined;
  const board = { x: boardX, y: boardY, width: boardWidth, height: boardHeight };
  const isControl = intent.control !== undefined;
  const kind = isControl ? 'practice-control-rectangles' : 'practice-discard-rectangles';
  if (['open-table', 'start'].includes(intent.control)) return false;
  const expectedRegions = isControl ? practiceControlGuardRegions(board, intent.bounds,
    readPracticeActiveSeat({ width: geometry.width, height: geometry.height, rgb }, board))
    : practiceDiscardGuardRegions(board, intent.bounds);
  if (!expectedRegions || intent.pixelGuard?.kind !== kind ||
      !isDeepStrictEqual(expectedRegions, intent.pixelGuard.regions)) return false;
  const guarded = createHash('sha256');
  for (const [left, top, w, h] of expectedRegions) {
    for (let row = top; row < top + h; row++) {
      const begin = (row * geometry.width + left) * 3;
      guarded.update(rgb.subarray(begin, begin + w * 3));
    }
  }
  const digest = guarded.digest('base64');
  return digest === intent.pixelGuard.rgbSha256Base64 && digest === action.pixelGuardRgbSha256Base64;
}

function inspectNativeRows(rows, images, errors) {
  const sent = [];
  const seenIntents = new Map();
  const active = new Map();
  const steps = new Set();
  const runIds = new Set();
  const matchIds = new Set();
  let previousTime = -Infinity;
  let previousFrame = -1;
  let lastCapture = null;
  let windowHandle;
  let windowProcess;
  let refused = 0;
  if (rows[0]?.type !== 'native.start' || rows[0]?.source !== 'windows-physical-practice' ||
      rows.at(-1)?.type !== 'native.end') {
    errors.push('Native journal needs a Windows practice start and end record.');
  }
  for (const [index, row] of rows.entries()) {
    const milliseconds = atMs(row?.at);
    if (!Number.isFinite(milliseconds) || milliseconds < previousTime) errors.push(`Native row ${index + 1}: invalid timestamp.`);
    previousTime = milliseconds;
    if (row.type === 'native.start' && index === 0 || row.type === 'native.end' && index === rows.length - 1) {
      if (row.failure) errors.push(`Native run reported: ${row.failure}.`);
      continue;
    }
    if (row.type === 'action-intent') {
      const intent = row.intent;
      if (!intent || ![intent.intentId, intent.runId, intent.matchId, intent.roundId, intent.turnId, intent.stepId].every(nonempty) ||
          seenIntents.has(intent.intentId) || intent.clickMode !== 'window' || !integer(intent.untilTickMs)) {
        errors.push(`Native row ${index + 1}: invalid or duplicate window intent.`);
        continue;
      }
      seenIntents.set(intent.intentId, row);
      active.set(intent.intentId, row);
      continue;
    }
    if (row.type === 'frame') {
      const frame = row.frame;
      if (!integer(frame?.index) || frame.index < 0 || frame.index <= (lastCapture?.frame.index ?? -1) ||
          !isImagePath(frame.image) || typeof frame.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(frame.sha256) ||
          row.action != null || (row.events !== undefined && !Array.isArray(row.events))) {
        errors.push(`Native row ${index + 1}: invalid capture frame record.`);
      } else {
        lastCapture = row;
      }
      continue;
    }
    const action = row.action;
    const request = active.get(action?.intentId);
    if (row.type !== 'action-outcome' || !request) {
      errors.push(`Native row ${index + 1}: unrecognized row or outcome without a unique intent.`);
      continue;
    }
    const { intent } = request;
    active.delete(action.intentId);
    if (action.inputStatus === 'refused' && action.performed === false && safeRefusals.has(action.reason)) {
      refused++;
      continue;
    }
    if (action.inputStatus !== 'sent' || action.performed !== true) {
      errors.push(`Native step ${intent.stepId}: input delivery is unconfirmed.`);
      continue;
    }
    const knownControl = nonempty(intent.control) && (Object.hasOwn(controlLabels, intent.control) || intent.control === 'chi-option');
    const validAction = knownControl ? intent.tile === undefined : intent.control === undefined && tileFaces.includes(intent.tile);
    const key = JSON.stringify([intent.runId, intent.matchId, intent.stepId]);
    const identity = ['runId', 'matchId', 'roundId', 'turnId', 'stepId', 'tile', 'control']
      .every(field => intent[field] === action[field]);
    if (!validAction || !identity || steps.has(key) || action.frameIndex <= previousFrame ||
        action.clickMode !== 'window' || !integer(action.tickMs) || action.tickMs > intent.untilTickMs ||
        lastCapture !== null && !isDeepStrictEqual(lastCapture.frame, row.frame) ||
        !validFrame(row, intent, action, images)) {
      errors.push(`Native step ${intent.stepId}: invalid, duplicate, expired, or unverified frame/input evidence.`);
      continue;
    }
    windowHandle ??= intent.window.handle;
    windowProcess ??= intent.window.processId;
    if (windowHandle !== intent.window.handle || windowProcess !== intent.window.processId)
      errors.push(`Native step ${intent.stepId}: input targeted a different window.`);
    steps.add(key);
    runIds.add(intent.runId);
    matchIds.add(intent.matchId);
    previousFrame = action.frameIndex;
    sent.push({ intent, action, frame: row.frame, capture: lastCapture,
      started: atMs(request.at), finished: milliseconds });
  }
  if (active.size) errors.push('Native input intents without outcomes remain.');
  if (runIds.size !== 1 || matchIds.size !== 1) errors.push('Expected input evidence from exactly one native run and one practice match.');
  return { sent, refused };
}

function clickMatches(entry, row) {
  const time = atMs(row.at);
  const detail = row.details;
  if (detail.trusted !== true || time < entry.started || time > entry.finished + browserClickLagMs ||
      time > entry.started + effectLagMs || !pair(detail.boardPoint) || !pair(detail.boardSize) ||
      detail.boardSize.some(size => size <= 0)) return false;
  const { x, y } = entry.intent.clientPoint;
  const [left, top, width, height] = entry.frame.board;
  const [pressX, pressY] = detail.boardPoint;
  if (pressX < 0 || pressY < 0 || pressX >= detail.boardSize[0] || pressY >= detail.boardSize[1] ||
      Math.abs(left + pressX * width / detail.boardSize[0] - x) > coordinateTolerance ||
      Math.abs(top + pressY * height / detail.boardSize[1] - y) > coordinateTolerance) return false;
  const { control, tile } = entry.intent;
  if (!control) return detail.wait === 'your-discard' && detail.selectable === true && integer(detail.slot) &&
    detail.slot >= 0 && detail.slot < 17 && tileFromLog(detail.face) === tile;
  if (control === 'chi-option') return nonempty(detail.label) && !knownButtonLabels.has(detail.label);
  return controlLabels[control]?.includes(detail.label);
}

function sameFrameAdvice(entry, click, preceding, expectedRoundId) {
  const { intent, frame, capture } = entry;
  const current = capture?.events?.findLast(event => event?.type === 'table');
  const advice = capture?.decision;
  const turnId = intent.turnId;
  const turn = current?.turn;
  if (!expectedRoundId || intent.roundId !== expectedRoundId || !turnId.startsWith(`${expectedRoundId}/turn-`) ||
      !/^[1-9]\d*$/u.test(turnId.slice(`${expectedRoundId}/turn-`.length)) || current?.roundId !== expectedRoundId ||
      current.turnId !== turnId || current.source?.frameIndex !== frame.index || current.state?.observation !== 'table' ||
      turn?.activeSeat !== 'bottom' || turn.canDiscard !== true || !Array.isArray(turn.candidateSlots) ||
      advice?.roundId !== expectedRoundId || advice.turnId !== turnId || advice.sourceFrameIndex !== frame.index ||
      advice.runId !== intent.runId || advice.matchId !== intent.matchId || advice.geometryVersion !== frame.source.version ||
      advice.sourceTimeMs !== current.source.timeMs || advice.basedOnAvailableAtMs !== current.availableAtMs ||
      ![advice.computedAtMs, current.availableAtMs, turn.deadlineAtMs].every(Number.isFinite) ||
      advice.computedAtMs < current.availableAtMs || advice.computedAtMs >= turn.deadlineAtMs ||
      !Array.isArray(advice.candidates)) return false;

  const independent = preceding.findLast(row => row.type === 'ui.state' && sameTurn(row, click))?.details;
  const slots = independent?.discardSlots;
  if (independent?.wait !== 'your-discard' || String(independent.activeSeat) !== '0' || !Array.isArray(slots) ||
      slots.length !== independent.discardable || slots.length !== turn.candidateSlots.length ||
      slots.length !== advice.candidates.length || slots.length < 1 || slots.length > 17) return false;

  const expected = new Map();
  for (const slot of slots) {
    const tile = tileFromLog(slot?.face);
    if (!integer(slot?.slot) || slot.slot < 0 || slot.slot >= 17 || !tile || expected.has(`web-tile-${slot.slot + 1}`)) return false;
    expected.set(`web-tile-${slot.slot + 1}`, tile);
  }
  const selectedId = `web-tile-${click.details.slot + 1}`;
  const visual = new Map(turn.candidateSlots.map(slot => [slot?.id, slot]));
  const presented = new Map(advice.candidates.map(candidate => [candidate?.slotId, candidate]));
  if (advice.recommendedSlotId !== selectedId || expected.get(selectedId) !== intent.tile ||
      !isDeepStrictEqual(visual.get(selectedId)?.bounds, intent.bounds)) return false;
  if (!['balanced', 'attack', 'defense'].every(name => advice.recommendations?.[name] === null ||
      expected.has(advice.recommendations?.[name]))) return false;
  return [...expected].every(([id, tile]) => visual.get(id)?.tile === tile && rectangle(visual.get(id).bounds) &&
    presented.get(id)?.tile === tile && presented.get(id).legal === 'valid' &&
    Array.isArray(presented.get(id).reasons) && presented.get(id).reasons.some(nonempty));
}

function measureAdviceLatency(entry, click, preceding) {
  const opened = preceding.find(row => row.type === 'ui.state' && sameTurn(row, click) &&
    row.details.wait === 'your-discard' && row.details.discardable > 0);
  const decidedAt = atMs(entry.frame.observedAt) + entry.capture.decision.computedAtMs - entry.frame.observedAtMs;
  const latency = Math.ceil(decidedAt - atMs(opened?.at));
  return Number.isFinite(latency) && latency >= 0 && latency <= adviceLimitMs ? latency : null;
}

function chowClaimForLabel(label, face) {
  if (!Number.isInteger(face) || face < 0 || face > 26) return null;
  const suit = ['條', '萬', '筒'][Math.floor(face / 9)];
  const incoming = face % 9 + 1;
  const compact = /^([1-9])([1-9])([1-9])([萬筒條])$/u.exec(label);
  let ranks;
  if (compact) {
    if (compact[4] !== suit) return null;
    ranks = compact.slice(1, 4).map(Number);
  } else {
    if (!/^(?:[1-9][萬筒條]|「[1-9][萬筒條]」){3}$/u.test(label)) return null;
    const tiles = [...label.matchAll(/(「?)([1-9])([萬筒條])」?/gu)];
    const highlighted = tiles.filter(([, mark]) => mark === '「');
    if (tiles.some(tile => tile[3] !== suit) || highlighted.length !== 1 || Number(highlighted[0][2]) !== incoming) return null;
    ranks = tiles.map(tile => Number(tile[2]));
  }
  const position = ranks.indexOf(incoming);
  return position !== -1 && ranks[1] === ranks[0] + 1 && ranks[2] === ranks[1] + 1 ? 4 + position : null;
}

function engineEffect(entry, click, preceding, following) {
  const control = entry.intent.control;
  const recentState = preceding.findLast(row => row.type === 'ui.state');
  const current = following.filter(row => sameTurn(row, click));
  const laterState = current.find(row => row.type === 'ui.state');
  const optionMenu = laterState?.details;
  const response = current.find(row => row.type === 'claim.responses');
  const playerClaim = Array.isArray(response?.details.actions)
    ? response.details.actions.find(action => action?.seat === 0)?.claim : undefined;
  const modalChanged = optionMenu && JSON.stringify([recentState?.details.dialog, recentState?.details.choices]) !==
    JSON.stringify([optionMenu.dialog, optionMenu.choices]);
  const enteredMenu = modalChanged && optionMenu.wait === 'claim' && optionMenu.choices?.includes('返回');
  const ownWin = following.find(row => row.round === click.round && row.type === 'round.win' && row.details.winner === 0);
  if (!control) {
    const wasWaiting = preceding.findLast(row => sameTurn(row, click) && ['discard.wait', 'discard'].includes(row.type));
    const discard = current.find(row => row.type === 'discard');
    if (wasWaiting?.type !== 'discard.wait' || wasWaiting.details.seat !== 0 ||
        discard?.details.seat !== 0 || tileFromLog(discard.details.face) !== entry.intent.tile) return null;
    return discard;
  }
  switch (control) {
    case 'open-table':
      return click.round === null ? following.find(row => row.type === 'round.start') : null;
    case 'start':
      return following.find(row => row.type === 'turn.start' && row.round === click.round && row.turn === 1);
    case 'next-round':
      return following.find(row => row.type === 'round.start' && row.round === click.round + 1);
    case 'pass':
      return playerClaim === 0 ? response : click.details.wait === 'dialog' && optionMenu?.wait === 'your-discard' ? laterState : null;
    case 'peng':
      return playerClaim === 8 ? response : null;
    case 'chi':
      return [4, 5, 6].includes(playerClaim) ? response : enteredMenu ? laterState : null;
    case 'kong':
      return playerClaim === 16 ? response : modalChanged && optionMenu.dialog === '選擇要槓的牌' ? laterState : null;
    case 'hu':
      return ownWin ?? (playerClaim === 32 ? response : enteredMenu ? laterState : null);
    case 'ting':
    case 'cancel-ting':
      return current.find(row => row.type === 'ui.state' && typeof row.details.readySelection === 'boolean' &&
        row.details.readySelection === (control === 'ting') && row.details.readySelection !== recentState?.details.readySelection);
    case 'back':
      return modalChanged ? laterState : null;
    case 'chi-option': {
      if (recentState?.details.dialog === '選擇要槓的牌')
        return current.find(row => row.type === 'draw.supplement' && row.details.seat === 0);
      if (ownWin || playerClaim === 32) return ownWin ?? response;
      const offer = preceding.findLast(row => row.type === 'claim.wait' && sameTurn(row, click));
      const wanted = chowClaimForLabel(click.details.label, Number(offer?.details.face));
      return wanted !== null && playerClaim === wanted ? response : null;
    }
    default:
      return null;
  }
}

function inspectRounds(rows, proofs, minimumRounds, requireNextRound, errors) {
  const rounds = new Map();
  const roundsByAdvance = new Map();
  const ownDiscards = new Set(proofs.filter(proof => proof.kind === 'discard').map(proof => proof.effectSeq));
  const opening = proofs.filter(proof => proof.kind === 'open-table');
  if (minimumRounds > 0 && opening.length !== 1) errors.push('A full round must begin with one verified native table opening.');
  if (opening.length === 1) roundsByAdvance.set(opening[0].effectSeq, opening[0]);
  for (const proof of proofs.filter(proof => proof.kind === 'next-round')) roundsByAdvance.set(proof.effectSeq, proof);
  let activeRound = null;
  let previousTurn = 0;
  let activeSeat = null;
  let discarded = false;
  for (const row of rows) {
    if (!row.details || typeof row.details !== 'object') continue;
    if (row.type === 'round.start') {
      const previous = rounds.get(activeRound);
      if (!integer(row.round) || row.round < 1 || rounds.has(row.round) ||
          activeRound !== null && (row.round !== activeRound + 1 || !previous?.settlement)) {
        errors.push(`Table row ${row.seq}: invalid round opening.`);
        continue;
      }
      activeRound = row.round;
      previousTurn = 0;
      activeSeat = null;
      discarded = false;
      const advance = roundsByAdvance.get(row.seq);
      if (minimumRounds > 0 && !advance) errors.push(`Round ${row.round}: opening lacks native input evidence.`);
      rounds.set(row.round, { round: row.round, first: row.seq, advance: advance?.stepId ?? null,
        start: null, win: null, settlement: null });
      continue;
    }
    const round = rounds.get(row.round);
    if (row.type === 'turn.start') {
      if (!round || row.round !== activeRound || row.turn !== previousTurn + 1 || !seat(row.details.seat) || round.settlement)
        errors.push(`Table row ${row.seq}: invalid turn order.`);
      previousTurn = row.turn;
      activeSeat = row.details.seat;
      discarded = false;
      if (round && row.turn === 1) {
        round.start = row.seq;
        if (minimumRounds > 0 && !proofs.some(proof => proof.kind === 'start' && proof.effectSeq === row.seq))
          errors.push(`Round ${row.round}: starting the hand lacks native input evidence.`);
      }
    }
    if (row.type === 'discard') {
      if (row.round !== activeRound || row.turn !== previousTurn || row.details.seat !== activeSeat ||
          !tileFromLog(row.details.face) || discarded || round?.settlement) {
        errors.push(`Table row ${row.seq}: invalid or duplicate discard.`);
      }
      discarded = true;
      if (row.details.seat === 0 && !ownDiscards.has(row.seq))
        errors.push(`Table row ${row.seq}: own discard has no matched native input.`);
    }
    if (row.type === 'round.win') {
      const winningTile = row.details.result?.winningTile;
      if (!round || round.win || round.settlement || !seat(row.details.winner) || row.round !== activeRound ||
          row.turn !== previousTurn ||
          !(row.details.from === null || seat(row.details.from) && row.details.from !== row.details.winner) ||
          !integer(winningTile) || winningTile < 0 || winningTile > 41) {
        errors.push(`Table row ${row.seq}: invalid or ambiguous win.`);
      } else round.win = row;
    }
    if (row.type === 'round.score') {
      const amounts = row.details.adjustments;
      if (!round?.win || round.settlement || !sameTurn(round.win, row) ||
          !Array.isArray(amounts) || amounts.length !== 4 || !amounts.every(integer) ||
          amounts.reduce((sum, amount) => sum + amount, 0) !== 0 || amounts[round.win.details.winner] <= 0) {
        errors.push(`Table row ${row.seq}: score does not confirm a unique win.`);
      } else round.settlement = { kind: 'win', winner: round.win.details.winner, seq: row.seq };
    }
    if (row.type === 'round.draw') {
      if (!round || round.win || round.settlement || row.round !== activeRound || row.turn !== previousTurn ||
          row.details.remaining !== 0)
        errors.push(`Table row ${row.seq}: invalid or duplicate draw.`);
      else round.settlement = { kind: 'draw', seq: row.seq };
    }
  }
  const completed = [...rounds.values()].filter(round => round.settlement && round.start);
  if (completed.length < minimumRounds) errors.push(`Expected ${minimumRounds} complete round(s); verified ${completed.length}.`);
  if (minimumRounds > 0 && [...rounds.values()].some(round => round.win && !round.settlement))
    errors.push('Recording contains a win without a score.');
  if (minimumRounds > 0 && [...rounds.values()].some(round => round.start && !round.settlement))
    errors.push('Recording ends with an unfinished active hand.');
  if (requireNextRound && !proofs.some(proof => proof.kind === 'next-round' &&
      completed.some(round => round.round === proof.round && round.settlement.seq < proof.clickSeq))) {
    errors.push('No verified next-round click after a completed round.');
  }
  return completed.map(round => ({ round: round.round, startSeq: round.first, ...round.settlement }));
}

function verifyVisibleSettlements(tableRows, tableOpenings, nativeRows, sent, images, completed, errors) {
  const witness = [];
  const window = sent[0]?.intent.window;
  for (const round of completed) {
    const ordinal = tableOpenings.findIndex(opening => opening.seq === round.startSeq) + 1;
    const roundId = `round-${ordinal}`;
    const resultAt = atMs(tableRows[round.seq - 1].at);
    const nextAt = atMs(tableOpenings[ordinal]?.at);
    const capture = nativeRows.find(row => {
      const at = atMs(row?.at);
      const source = row?.frame?.source;
      if (row?.type !== 'frame' || at < resultAt || Number.isFinite(nextAt) && at >= nextAt ||
          row.view?.family !== 'settlement' || !source?.foreground || source.processId !== window?.processId ||
          !rectangle(row.frame.board) || !Array.isArray(row.events)) return false;
      const state = row.events.findLast(event => event?.type === 'table' && event.roundId === roundId &&
        event.source?.frameIndex === row.frame.index)?.state;
      const result = row.events.find(event => event?.type === 'settlement' && event.roundId === roundId &&
        event.source?.frameIndex === row.frame.index)?.settlement;
      return state?.observation === 'settlement' && state.settlement?.outcome === round.kind && result?.outcome === round.kind &&
        state.settlement.winner === (round.kind === 'win' ? seatNames[round.winner] : null) && framePixels(row.frame, images);
    });
    if (!capture) errors.push(`Round ${round.round}: engine result has no matching visible settlement capture.`);
    else witness.push({ round: round.round, roundId, frameIndex: capture.frame.index, image: capture.frame.image, effectSeq: round.seq });
  }
  return witness;
}

function verifyRoundTransitions(tableOpenings, proofs, sent, completed, verifiedDiscards, errors) {
  const nativeSteps = new Map(sent.map(step => [step.intent.intentId, step]));
  const transitions = [];
  for (const advance of proofs.filter(proof => proof.kind === 'next-round')) {
    const finished = completed.find(round => round.round === advance.round && round.seq < advance.clickSeq);
    if (!finished) continue;
    const nextOrdinal = tableOpenings.findIndex(row => row.seq === advance.effectSeq) + 1;
    const previousId = `round-${nextOrdinal - 1}`;
    const nextId = `round-${nextOrdinal}`;
    const newRound = tableOpenings[nextOrdinal - 1]?.round;
    const advanceStep = nativeSteps.get(advance.intentId);
    const settlement = advanceStep.capture?.events?.find(event => event?.type === 'table');
    if (advanceStep.intent.roundId !== previousId || settlement?.roundId !== previousId ||
        settlement.state?.observation !== 'settlement' || settlement.state.settlement?.outcome !== finished.kind) {
      errors.push(`Round ${advance.round}: native advance frame lacks matching visible settlement.`);
      continue;
    }

    const start = proofs.find(proof => proof.kind === 'start' && proof.round === newRound);
    const firstDiscard = proofs.find(proof => proof.kind === 'discard' && proof.round === newRound);
    if (nextOrdinal < 2 || !start || start.frameIndex <= advance.frameIndex || !firstDiscard || firstDiscard.frameIndex <= start.frameIndex) {
      errors.push(`Round ${advance.round}: no verified start and first native discard after advance.`);
      continue;
    }

    const { intent, frame } = nativeSteps.get(firstDiscard.intentId);
    const expectedTurn = `${nextId}/turn-1`;
    if (intent.turnId !== expectedTurn || !verifiedDiscards.has(firstDiscard.intentId)) {
      errors.push(`Round ${newRound}: first native discard lacks fresh, eligible advice under the new round ID.`);
      continue;
    }
    transitions.push({ from: previousId, to: nextId, firstTurn: expectedTurn, frameIndex: frame.index,
      advanceStep: advance.stepId, discardStep: firstDiscard.stepId });
  }
  return transitions;
}

function verifyCursor(samples, windows, errors) {
  if (!Array.isArray(samples) || samples.length < 2 || samples.some((sample, index) =>
    !integer(sample?.t) || typeof sample.m !== 'boolean' || index > 0 && sample.t <= samples[index - 1].t)) {
    errors.push('Independent cursor samples must have strictly increasing epoch timestamps and movement flags.');
    return [];
  }
  return windows.map(({ stepId, from, until }) => {
    const first = samples.findLastIndex(sample => sample.t <= from);
    const last = samples.findIndex(sample => sample.t > until);
    const interval = first < 0 || last < 0 ? [] : samples.slice(first, last + 1);
    let status = 'stationary';
    if (interval.length < 2 || interval.some((sample, index) => index > 0 && sample.t - interval[index - 1].t > cursorMaximumGapMs))
      status = 'missing-coverage';
    else if (interval.slice(1).some(sample => sample.m)) status = 'movement-observed';
    if (status !== 'stationary') errors.push(`Native step ${stepId}: cursor proof ${status}.`);
    return { stepId, status, from, until };
  });
}

export function verifyNativePractice({ tableRows, nativeRows, cursorSamples, images = new Map(), minimumRounds = 1,
  requireNextRound = false }) {
  const errors = [];
  if (!integer(minimumRounds) || minimumRounds < 0) throw new TypeError('Minimum rounds must be a nonnegative integer.');
  const practiceMode = nativeRows[0]?.practiceMode ?? 'autonomous';
  if (!['autonomous', 'exercise'].includes(practiceMode) || practiceMode === 'exercise' && (minimumRounds > 0 || requireNextRound))
    errors.push('A scripted control exercise cannot prove an autonomous round.');
  const session = tableRows[0]?.session;
  const requestedSeed = tableRows[0]?.details?.requestedSeed;
  const seed = integer(requestedSeed) && requestedSeed > 0 && requestedSeed < 2147483647 ? requestedSeed : null;
  let previousAt = -Infinity;
  if (!nonempty(session) || tableRows[0]?.type !== 'session.start') errors.push('Table log lacks a dedicated session start.');
  for (const [index, row] of tableRows.entries()) {
    const milliseconds = atMs(row?.at);
    if (row?.session !== session || row?.seq !== index + 1 || !Number.isFinite(milliseconds) || milliseconds < previousAt ||
        !nonempty(row.type) || !row.details || typeof row.details !== 'object' || Array.isArray(row.details)) {
      return { passed: false, session, steps: [], rounds: [], cursor: [], errors: [...errors, 'Invalid or non-contiguous table log.'] };
    }
    previousAt = milliseconds;
    if (['error', 'rejection', 'auto.dispatch', 'auto.error', 'browser.error'].includes(row.type))
      errors.push(`Table row ${row.seq}: browser error or competing automation (${row.type}).`);
  }
  const { sent, refused } = inspectNativeRows(nativeRows, images, errors);
  const tableOpenings = tableRows.filter(row => row.type === 'round.start');
  const nativeRoundIds = new Map(tableOpenings.map((opening, index) => [opening.round, `round-${index + 1}`]));
  const strictRounds = practiceMode === 'autonomous' && (minimumRounds > 0 || requireNextRound);
  const clicks = tableRows.filter(row => row.type === 'ui.click');
  const counted = new Set();
  const verifiedDiscards = new Set();
  const proofs = [];
  const cursorWindows = [];
  let previousSeq = 0;
  for (const entry of sent) {
    const { stepId } = entry.intent;
    const matches = clicks.filter(row => clickMatches(entry, row));
    if (matches.length !== 1 || counted.has(matches[0].seq) || matches[0].seq <= previousSeq) {
      errors.push(`Native step ${stepId}: expected one distinct trusted board click at the measured point.`);
      continue;
    }
    const click = matches[0];
    counted.add(click.seq);
    previousSeq = click.seq;
    const nextClick = clicks.find(row => row.seq > click.seq);
    const preceding = tableRows.slice(0, click.seq - 1);
    const following = tableRows.slice(click.seq, (nextClick?.seq ?? tableRows.length + 1) - 1)
      .filter(row => atMs(row.at) - atMs(click.at) <= effectLagMs);
    const effect = engineEffect(entry, click, preceding, following);
    if (!effect) {
      errors.push(`Native step ${stepId}: trusted click did not have the expected table or engine effect.`);
      continue;
    }
    const intent = entry.intent;
    let adviceLatencyMs = null;
    if (strictRounds && !intent.control) {
      if (sameFrameAdvice(entry, click, preceding, nativeRoundIds.get(click.round))) {
        adviceLatencyMs = measureAdviceLatency(entry, click, preceding);
        if (adviceLatencyMs === null) errors.push(`Native step ${stepId}: complete advice did not arrive within five seconds of the legal window.`);
        else verifiedDiscards.add(intent.intentId);
      } else errors.push(`Native step ${stepId}: discard lacks complete, fresh, eligible advice for the independent legal slots.`);
    }
    proofs.push({ stepId, intentId: intent.intentId, kind: intent.control ?? 'discard', tile: intent.tile ?? null,
      round: click.round, turn: click.turn, frameIndex: entry.frame.index, clickSeq: click.seq, effectSeq: effect.seq,
      effectType: effect.type, ...(adviceLatencyMs !== null && { adviceLatencyMs }) });
    cursorWindows.push({ stepId, from: entry.started, until: Math.max(atMs(click.at), entry.finished) });
  }
  for (const click of clicks) if (!counted.has(click.seq)) errors.push(`Table row ${click.seq}: input has no matching Windows action.`);
  if (!proofs.length) errors.push('No verified native practice action.');
  if (minimumRounds > 0 && !proofs.some(proof => proof.kind === 'discard')) errors.push('No verified native discard.');
  const rounds = inspectRounds(tableRows, proofs, minimumRounds, requireNextRound, errors);
  const settlements = strictRounds ? verifyVisibleSettlements(tableRows, tableOpenings, nativeRows, sent, images, rounds, errors) : [];
  const transitions = requireNextRound ? verifyRoundTransitions(tableOpenings, proofs, sent, rounds, verifiedDiscards, errors) : [];
  const cursor = verifyCursor(cursorSamples, cursorWindows, errors);
  return { passed: errors.length === 0, session, seed, practiceMode, sent: sent.length, refused,
    steps: proofs, rounds, settlements, transitions, cursor, errors };
}

async function main() {
  const { values } = parseArgs({ options: {
    table: { type: 'string' }, native: { type: 'string' }, cursor: { type: 'string' },
    'frames-dir': { type: 'string' }, 'minimum-rounds': { type: 'string' }, 'require-next-round': { type: 'boolean' },
    report: { type: 'string' }, help: { type: 'boolean' },
  } });
  const usage = 'Usage: node scripts/phase3-verify-native.mjs --table <table.ndjson> --native <native.ndjson> --cursor <cursor.ndjson> --frames-dir <native-output> [--minimum-rounds <count>] [--require-next-round] [--report <file.json>]';
  if (values.help) return console.log(usage);
  if (![values.table, values.native, values.cursor, values['frames-dir']].every(nonempty)) throw new Error(usage);
  const [tableRows, nativeRows, cursorSamples] = await Promise.all([values.table, values.native, values.cursor]
    .map(async file => parseNdjson(await readFile(file, 'utf8'), file)));
  const images = new Map();
  for (const path of new Set(nativeRows.map(row => row?.frame?.image).filter(isImagePath))) {
    try { images.set(path, await readFile(resolve(values['frames-dir'], path))); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const result = verifyNativePractice({ tableRows, nativeRows, cursorSamples, images,
    minimumRounds: Number(values['minimum-rounds'] ?? 1), requireNextRound: values['require-next-round'] });
  const summary = JSON.stringify(result, null, 2) + '\n';
  if (values.report) await writeFile(values.report, summary, { flag: 'wx' });
  console.log(summary.trimEnd());
  if (!result.passed) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
