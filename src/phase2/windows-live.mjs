import { randomUUID } from 'node:crypto';
import { createWindowsWindowSource, windowsRegionReselectionRequired } from './windows-source.mjs';
import { createWindowsPhaseTwoOverlay } from './windows-overlay.mjs';
import { recognizePhaseTwoFrame } from './phase2-live-frame.mjs';
import { createPhaseTwoVision } from './phase2-vision.mjs';
import { createStrategyRuntime, DEFAULT_STRATEGY_PROFILE } from './phase2-strategy.mjs';
import { phaseTwoAdviceDeadline, readPhaseTwoDecision } from './phase2-contract.mjs';
import { createOpponentWaitTracker } from './phase2-opponent-waits.mjs';

export function pickWindowsNativeSlot(table, decision) {
  if (!decision?.recommendedSlotId || table.turn.canDiscard !== true || table.turn.deadlineAtMs === null ||
      table.turn.advisoryOnly === true || table.state.actionPrompts?.visible) return null;
  readPhaseTwoDecision(decision, table);
  if (table.turn.candidateSlots.some(slot => slot.tile === null || slot.bounds === null) ||
      decision.candidates.some(candidate => candidate.legal === 'unknown')) return null;
  const slot = table.turn.candidateSlots.find(candidate => candidate.id === decision.recommendedSlotId);
  const legal = decision.candidates.find(candidate => candidate.slotId === slot?.id)?.legal;
  return slot?.bounds && legal === 'valid' ? slot : null;
}

export function createWindowsPhaseTwoLive({ handle, region, processId, layout, profile = DEFAULT_STRATEGY_PROFILE, style,
  calibrationModel, recordActionIntent, worker, clickMode = 'pointer', now = () => performance.now() }) {
  const runId = randomUUID();
  const mediaId = `windows:${handle}:${runId}`;
  const start = now();
  const strategy = createStrategyRuntime(profile, style, { calibrationModel });
  const source = createWindowsWindowSource({ handle, region, processId, layout, recordActionIntent, worker, now });
  const overlay = createWindowsPhaseTwoOverlay(source, { now });
  const vision = createPhaseTwoVision({ runId, mediaId, matchId: mediaId });
  const waits = createOpponentWaitTracker({ calibrationModel });
  let opponentWaits = null;
  let armed = false;
  let lastTimeMs = -1;
  let active = false;
  let lastTurn = null;
  let requestedStyle = style ?? profile.defaultStyle;
  let overlayEpoch = 0;
  let overlayState = { enabled: false, visible: false, markers: 0, reason: null };

  function clearOverlay() {
    overlayEpoch++;
    overlayState = { ...overlayState, visible: false, markers: 0 };
    return overlay.hide();
  }

  async function setOverlayEnabled(enabled) {
    overlayState = { enabled, visible: false, markers: 0, reason: null };
    if (!enabled) {
      await clearOverlay();
      return;
    }
    const epoch = ++overlayEpoch;
    const ready = await overlay.prepare();
    if (epoch === overlayEpoch && !ready.ready) {
      overlayState = { ...overlayState, enabled: false, reason: ready.reason };
    }
  }

  function setStyle(name) {
    if (!Object.hasOwn(profile.styles, name)) throw new Error('Unknown strategy style.');
    requestedStyle = name;
    if (lastTurn === null) strategy.setStyle(name);
  }

  function setAutoEnabled(value) {
    armed = value === true;
    source.setAutoEnabled(armed);
  }

  async function captureBlocked(reason, messages = [], action = null) {
    setAutoEnabled(false);
    await setOverlayEnabled(false);
    // A missing interval breaks the evidence chain for any prior turn.
    const observedAtMs = now();
    lastTimeMs = Math.max(observedAtMs - start, lastTimeMs + 0.001);
    const blocked = frameMessages({ observedAtMs, frameIndex: null, geometry: { version: 'unavailable', ...region } }, {
      state: { observation: 'unknown', issues: [], seats: ['bottom', 'left', 'top', 'right'].map(position =>
        ({ position, hand: null, discards: null, melds: null, flowers: null })) },
      signals: { gap: true },
    });
    const joined = [...messages, ...blocked];
    return { frame: null, messages: joined, decision: null, action, blocked: reason, armed,
      opponentWaitUpdate: observeWaits(joined), opponentWaits };
  }

  async function tick() {
    const captureOverlayEpoch = overlayEpoch;
    let frame;
    try {
      frame = await source.capture();
    } catch (error) {
      return captureBlocked(error.message);
    }

    lastTimeMs = Math.max(frame.observedAtMs - start, lastTimeMs + 0.001);
    const recognition = recognizePhaseTwoFrame(frame);
    const messages = frameMessages(frame, recognition);
    const table = messages.at(-1);
    const at = now();
    const cutoff = phaseTwoAdviceDeadline(table);
    let decision = null;
    let action = null;
    if (cutoff !== null && at < cutoff && table.turn.candidateSlots !== null) {
      decision = strategy.recommend(table, at);
      if (decision && now() >= cutoff) decision = null;
      if (armed) {
        const slot = pickWindowsNativeSlot(table, decision);
        if (slot) action = await source.click(frame, {
          runId, matchId: table.matchId, roundId: table.roundId, turnId: table.turnId,
          bounds: slot.bounds, tile: slot.tile, deadlineAtMs: cutoff, clickMode,
        });
        if (action?.reason === windowsRegionReselectionRequired) return captureBlocked(action.reason, messages, action);
      }
    }
    if (overlayState.enabled && captureOverlayEpoch === overlayEpoch) {
      if (action?.performed) await clearOverlay();
      else {
        const result = await overlay.update({ frame, table, decision });
        if (result.reason === windowsRegionReselectionRequired) return captureBlocked(result.reason, messages, action);
        if (captureOverlayEpoch === overlayEpoch) overlayState = { ...result, enabled: true };
      }
    }
    return { frame, messages, decision, action, blocked: null, armed, strategy: strategy.status(),
      recognitionProfile: recognition.state.observation === 'unknown' ? null : recognition.evidence?.profile ?? null,
      opponentWaitUpdate: observeWaits(messages), opponentWaits };
  }

  function observeWaits(messages) {
    let updated = null;
    for (const message of messages) {
      const report = waits.observe(message);
      if (report) updated = opponentWaits = report;
    }
    return updated;
  }

  function frameMessages(frame, observation) {
    const { version, width, height } = frame.geometry;
    const messages = vision.push({
      source: { timeMs: lastTimeMs, frameIndex: frame.frameIndex }, observedAtMs: frame.observedAtMs,
      availableAtMs: now(), geometry: { version, width, height }, observation,
    });
    for (const message of messages) strategy.observe(message);
    const table = messages.at(-1);
    if (table.turn.canDiscard === true && table.turnId !== lastTurn) {
      lastTurn = table.turnId;
      strategy.setStyle(requestedStyle);
    }
    return messages;
  }

  return Object.freeze({
    async tick() {
      if (active) throw new Error('A Windows frame is already being processed.');
      active = true;
      try { return await tick(); }
      finally { active = false; }
    },
    setAutoEnabled, setStyle, setOverlayEnabled, clearOverlay,
    setClickMode(value) {
      setAutoEnabled(false);
      clickMode = value;
    },
    overlayStatus: () => overlayState,
    setMode: strategy.setMode,
    strategyStatus: () => ({ ...strategy.status(), requestedStyle }),
    close() {
      setAutoEnabled(false);
      void overlay.dispose();
      source.close();
    },
  });
}
