import { phaseTwoAdviceDeadline, readPhaseTwoDecision, readPhaseTwoObservation } from './phase2-contract.mjs';

const turnKey = table => JSON.stringify([table.runId, table.matchId, table.roundId, table.turnId]);
const sameBounds = (left, right) => left === right || (left && right && left.every((value, index) => value === right[index]));

function sameSlots(basedOn, current) {
  const previous = basedOn.turn.candidateSlots;
  const live = current.turn.candidateSlots;
  return previous !== null && live !== null && previous.length === live.length && previous.every((slot, index) =>
    slot.id === live[index].id && slot.tile === live[index].tile && sameBounds(slot.bounds, live[index].bounds));
}

export function projectPhaseTwoSlot(bounds, image, viewport) {
  if (!bounds || !image || viewport.width <= 0 || viewport.height <= 0 || image.width <= 0 || image.height <= 0) return null;
  const scale = Math.min(viewport.width / image.width, viewport.height / image.height);
  return {
    left: (viewport.width - image.width * scale) / 2 + bounds[0] * scale,
    top: (viewport.height - image.height * scale) / 2 + bounds[1] * scale,
    width: bounds[2] * scale,
    height: bounds[3] * scale,
  };
}

export function createPhaseTwoMockController({ now, onChange = () => {}, onAction = () => {}, onCancel = () => {},
  isPlaybackCurrent = () => true, schedule = callback => setTimeout(callback, 0), unschedule = handle => clearTimeout(handle) }) {
  let runId = null;
  let mediaId = null;
  let playing = false;
  let autoEnabled = false;
  let strategyVersion = null;
  let observation = null;
  let advice = null;
  let pending = null;
  const played = new Set();
  const actions = [];
  const history = [];

  function cancel(reason) {
    if (!pending) return;
    const { handle, inputTable, decision } = pending;
    pending = null;
    unschedule(handle);
    onCancel({ reason, runId: inputTable.runId, roundId: inputTable.roundId, turnId: inputTable.turnId,
      slotId: decision.recommendedSlotId, cancelledAtMs: now() });
  }

  function current(inputTable, at) {
    if (!playing || !isPlaybackCurrent() || !observation || observation.turn.canDiscard !== true || observation.availableAtMs > at ||
      turnKey(observation) !== turnKey(inputTable) || observation.source.mediaId !== inputTable.source.mediaId ||
      observation.geometry?.version !== inputTable.geometry?.version || !sameSlots(inputTable, observation)) return false;
    return at <= phaseTwoAdviceDeadline(observation) &&
      (observation.turn.deadlineAtMs === null || at < observation.turn.deadlineAtMs);
  }

  function perform(mode, slotId, inputTable) {
    const at = now();
    const key = turnKey(inputTable);
    if (!current(inputTable, at) || observation.turn.advisoryOnly || inputTable.turn.advisoryOnly || played.has(key) ||
      (mode === 'automatic' && (!autoEnabled || observation.turn.deadlineAtMs === null))) return null;
    const slot = observation.turn.candidateSlots.find(candidate => candidate.id === slotId);
    const legality = advice?.decision.candidates.find(candidate => candidate.slotId === slotId)?.legal;
    if (!slot || !slot.tile || !slot.bounds || legality === 'invalid' || legality === 'unknown') return null;

    const record = {
      mode, runId, matchId: observation.matchId, roundId: observation.roundId, turnId: observation.turnId,
      slotId, tile: slot.tile, performedAtMs: at, source: { ...observation.source }, bounds: [...slot.bounds],
      geometryVersion: observation.geometry.version, strategyVersion,
      point: { x: slot.bounds[0] + slot.bounds[2] / 2, y: slot.bounds[1] + slot.bounds[3] / 2 },
    };
    played.add(key);
    actions.push(record);
    onAction(structuredClone(record));
    onChange();
    return record;
  }

  function scheduleAdvice() {
    if (!autoEnabled || !advice?.decision.recommendedSlotId || pending || !current(advice.inputTable, now()) ||
      observation.turn.advisoryOnly || advice.inputTable.turn.advisoryOnly ||
      played.has(turnKey(advice.inputTable)) || observation.turn.deadlineAtMs === null) return;
    const item = { ...advice, handle: null };
    pending = item;
    item.handle = schedule(() => {
      if (pending !== item) return;
      pending = null;
      if (!advice || advice.decision !== item.decision || strategyVersion !== item.decision.strategyVersion ||
        !perform('automatic', item.decision.recommendedSlotId, item.inputTable)) {
        onCancel({ reason: 'action-invalid', runId: item.inputTable.runId, roundId: item.inputTable.roundId,
          turnId: item.inputTable.turnId, slotId: item.decision.recommendedSlotId, cancelledAtMs: now() });
      }
    });
  }

  return Object.freeze({
    beginRun(nextRun, nextMedia, { preserveAuto = false } = {}) {
      cancel('new-run');
      runId = nextRun;
      mediaId = nextMedia;
      playing = false;
      if (!preserveAuto) autoEnabled = false;
      observation = advice = null;
      onChange();
    },
    setPlaying(value) {
      playing = Boolean(value);
      if (!playing) {
        cancel('paused');
        observation = advice = null;
      }
      onChange();
    },
    setAuto(value) {
      autoEnabled = Boolean(value);
      if (autoEnabled) scheduleAdvice();
      else cancel('automation-off');
      onChange();
    },
    setStrategyVersion(version, { changed = false } = {}) {
      if (strategyVersion === version && !changed) return;
      cancel('strategy-changed');
      strategyVersion = version;
      advice = null;
      onChange();
    },
    receiveObservation(input) {
      const message = readPhaseTwoObservation(input);
      if (!playing || message.runId !== runId || message.source.mediaId !== mediaId || message.availableAtMs > now()) return false;
      if (message.type === 'table' && observation && (message.availableAtMs < observation.availableAtMs ||
        message.observedAtMs < observation.observedAtMs || message.source.timeMs < observation.source.timeMs)) return false;
      if (message.type === 'table') observation = message;
      else if (message.type === 'settlement' || (message.type === 'gap' && message.gap.status === 'open')) observation = null;
      if (observation?.turn.advisoryOnly) cancel('advisory-only');
      if (advice && !current(advice.inputTable, now())) {
        cancel('observation-changed');
        advice = null;
      }
      onChange();
      return true;
    },
    receiveDecision(decision, inputTable) {
      try {
        readPhaseTwoDecision(decision, inputTable);
      } catch {
        return false;
      }
      const at = now();
      if (decision.strategyVersion !== strategyVersion || decision.computedAtMs > at ||
        !current(inputTable, at) || (advice && advice.decision.computedAtMs > decision.computedAtMs)) return false;
      cancel('new-decision');
      advice = { decision, inputTable, displayedAtMs: at };
      history.push(advice);
      onChange();
      scheduleAdvice();
      return true;
    },
    selectSlot(slotId, binding) {
      if (!observation || autoEnabled || !binding || turnKey(observation) !== binding.turnKey ||
        observation.geometry?.version !== binding.geometryVersion) return null;
      const slot = observation.turn.candidateSlots?.find(candidate => candidate.id === slotId);
      if (slot?.tile !== binding.tile || !sameBounds(slot?.bounds, binding.bounds)) return null;
      return perform('manual', slotId, observation);
    },
    bindingFor(slotId) {
      if (!observation || observation.turn.advisoryOnly || autoEnabled || !current(observation, now()) ||
        played.has(turnKey(observation))) return null;
      const slot = observation.turn.candidateSlots.find(candidate => candidate.id === slotId);
      const legality = advice?.decision.candidates.find(candidate => candidate.slotId === slotId)?.legal;
      if (!slot?.tile || !slot.bounds || legality === 'invalid' || legality === 'unknown') return null;
      return { turnKey: turnKey(observation), geometryVersion: observation.geometry.version, tile: slot.tile, bounds: [...slot.bounds] };
    },
    invalidate(reason) {
      cancel(reason);
      observation = advice = null;
      onChange();
    },
    readState() {
      const liveAdvice = advice && current(advice.inputTable, now()) ? advice : null;
      return { runId, mediaId, playing, autoEnabled, observation, advice: liveAdvice, actions: [...actions], history: [...history] };
    },
  });
}
