import { randomUUID } from 'node:crypto';
import { createWindowsWindowSource } from './windows-source.mjs';
import { recognizePhaseTwoFrame } from './phase2-live-frame.mjs';
import { createPhaseTwoVision } from './phase2-vision.mjs';
import { createStrategyRuntime } from './phase2-strategy.mjs';
import { phaseTwoAdviceDeadline, readPhaseTwoDecision } from './phase2-contract.mjs';

export function pickWindowsNativeSlot(table, decision) {
  if (!decision?.recommendedSlotId || table.turn.canDiscard !== true || table.turn.deadlineAtMs === null ||
      table.turn.advisoryOnly === true || table.state.actionPrompts?.visible) return null;
  readPhaseTwoDecision(decision, table);
  const slot = table.turn.candidateSlots.find(candidate => candidate.id === decision.recommendedSlotId);
  const legal = decision.candidates.find(candidate => candidate.slotId === slot?.id)?.legal;
  return slot?.bounds && legal === 'valid' ? slot : null;
}

export function createWindowsPhaseTwoLive({ handle, region, processId, profile, style, now = () => performance.now() }) {
  const runId = randomUUID();
  const mediaId = `windows:${handle}:${runId}`;
  const start = now();
  const source = createWindowsWindowSource({ handle, region, processId, now });
  const vision = createPhaseTwoVision({ runId, mediaId, matchId: mediaId });
  const strategy = createStrategyRuntime(profile, style);
  let armed = false;
  let lastTimeMs = -1;
  let active = false;

  function setAutoEnabled(value) {
    armed = value === true;
    source.setAutoEnabled(armed);
  }

  async function tick() {
    let frame;
    try {
      frame = await source.capture();
    } catch (error) {
      setAutoEnabled(false);
      // A missing interval breaks the evidence chain for any prior turn.
      const observedAtMs = now();
      lastTimeMs = Math.max(observedAtMs - start, lastTimeMs + 0.001);
      const blocked = frameMessages({ observedAtMs, frameIndex: null, geometry: { version: 'unavailable', ...region } }, {
        state: { observation: 'unknown', issues: [], seats: ['bottom', 'left', 'top', 'right'].map(position =>
          ({ position, hand: null, discards: null, melds: null, flowers: null })) },
        signals: { gap: true },
      });
      return { frame: null, messages: blocked, decision: null, action: null, blocked: error.message, armed };
    }

    lastTimeMs = Math.max(frame.observedAtMs - start, lastTimeMs + 0.001);
    const messages = frameMessages(frame, recognizePhaseTwoFrame(frame));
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
          bounds: slot.bounds, tile: slot.tile, deadlineAtMs: cutoff,
        });
      }
    }
    return { frame, messages, decision, action, blocked: null, armed, strategy: strategy.status() };
  }

  function frameMessages(frame, observation) {
    const { version, width, height } = frame.geometry;
    const messages = vision.push({
      source: { timeMs: lastTimeMs, frameIndex: frame.frameIndex }, observedAtMs: frame.observedAtMs,
      availableAtMs: now(), geometry: { version, width, height }, observation,
    });
    for (const message of messages) strategy.observe(message);
    return messages;
  }

  return Object.freeze({
    async tick() {
      if (active) throw new Error('A Windows frame is already being processed.');
      active = true;
      try { return await tick(); }
      finally { active = false; }
    },
    setAutoEnabled,
    close() {
      setAutoEnabled(false);
      source.close();
    },
  });
}
