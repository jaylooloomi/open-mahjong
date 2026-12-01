import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { openWindowsEventJournal } from '../phase2/windows-event-journal.mjs';

function overlayState(overlay, blockedReason) {
  const roles = new Map();
  const presentation = Array.isArray(overlay?.presentation) ? overlay.presentation : [];
  for (const mark of presentation) {
    if (typeof mark?.role === 'string') roles.set(mark.role, (roles.get(mark.role) ?? 0) + 1);
  }
  return {
    visible: typeof overlay?.visible === 'boolean' ? overlay.visible : null,
    markers: overlay?.markers ?? null,
    roles: Object.fromEntries([...roles].sort(([a], [b]) => a.localeCompare(b))),
    reason: overlay ? overlay.reason ?? null : blockedReason ?? null,
    captureExcluded: typeof overlay?.captureExcluded === 'boolean' ? overlay.captureExcluded : null,
    captureExclusionFailure: overlay?.captureExclusionFailure ?? null,
  };
}

export async function openPracticeMonitorLog(output, { now = Date.now } = {}) {
  await mkdir(output, { recursive: true });
  const path = join(output, 'monitor.ndjson');
  const journal = await openWindowsEventJournal(path);
  let lastState;
  let lastHealthAt = -Infinity;
  let observations = 0;
  let frames = 0;
  let lastFrameIndex = null;
  let lastEventId = 0;
  let lastRunId = null;
  let lastAdvice;
  let lastOverlay;

  function record(type, fields = {}) {
    if (type === 'target-selected') {
      lastState = undefined;
      lastHealthAt = -Infinity;
      lastEventId = 0;
      lastRunId = null;
      lastAdvice = undefined;
      lastOverlay = undefined;
    }
    return journal.record([{ ...fields, type, at: new Date(now()).toISOString() }], { durable: true });
  }

  async function observe(model) {
    const timestamp = now();
    const at = new Date(timestamp).toISOString();
    const { status, blockedReason, captureControls, runId, roundId, turnId, frameIndex, overlay, events = [] } = model;
    observations++;
    if (frameIndex != null && frameIndex !== lastFrameIndex) {
      lastFrameIndex = frameIndex;
      frames++;
    }
    if (runId && runId !== lastRunId) {
      if (lastRunId !== null) lastEventId = 0;
      lastRunId = runId;
    }
    const rows = [];
    const state = { status, reason: blockedReason ?? null,
      paused: captureControls?.paused === true, selecting: captureControls?.selecting === true };
    const stateKey = JSON.stringify(state);
    const changedState = stateKey !== lastState;
    for (const event of events) {
      if (event.id <= lastEventId) break;
      const { id, type, frameIndex, timeMs, roundId, turnId, label, detail, slotId } = event;
      rows.push({ type: 'table-event', at, event: { id, type, frameIndex, timeMs, roundId, turnId, label, detail, slotId } });
    }
    if (events.length) lastEventId = Math.max(lastEventId, events[0].id);
    rows.reverse();
    if (changedState) {
      rows.unshift({ type: 'capture-state', at, ...state, frameIndex: frameIndex ?? null });
      lastState = stateKey;
    }
    if (overlay || lastOverlay !== undefined) {
      const presentation = overlayState(overlay, blockedReason);
      const presentationKey = JSON.stringify(presentation);
      if (presentationKey !== lastOverlay) {
        rows.push({ type: 'overlay-state', at, ...presentation, frameIndex: frameIndex ?? null, roundId, turnId });
        lastOverlay = presentationKey;
      }
    }
    const decision = model.decision;
    const advice = { status: model.adviceState, roundId, turnId, activeSeat: model.activeSeat ?? null,
      recommendedSlotId: decision?.recommendedSlotId ?? null,
      historicalRecommendedSlotId: model.lastPreviewDecision?.recommendedSlotId ?? null,
      candidateCount: decision?.candidates?.length ?? null };
    const leadingIds = new Set([advice.recommendedSlotId, ...(decision?.recommendationGroups?.overall ?? [])]);
    const leading = (decision?.candidates ?? []).filter(candidate => leadingIds.has(candidate.slotId)).map(candidate => ({
      slotId: candidate.slotId, tile: candidate.tile, shanten: candidate.offense?.shanten, ukeire: candidate.offense?.ukeire,
      tatsuQuality: candidate.offense?.tatsu?.quality, dealInRisk: candidate.dealInRisk?.level ?? null,
      nextSeatImpact: candidate.nextSeatImpact?.level ?? null, reasons: candidate.reasons,
    }));
    const adviceKey = JSON.stringify([advice, blockedReason, leading]);
    if (advice.status && adviceKey !== lastAdvice) {
      rows.push({ type: 'advice-status', at, ...advice, frameIndex, reason: blockedReason ?? null, leading });
      lastAdvice = adviceKey;
    }
    if (changedState || timestamp - lastHealthAt >= 10_000) {
      rows.push({ type: 'capture-health', at, observations, frames, lastFrameIndex, runId, roundId, turnId,
        board: model.board ?? null, geometryVersion: model.geometryVersion ?? null,
        candidateCount: model.decision?.candidates?.length ?? null });
      lastHealthAt = timestamp;
    }
    if (rows.length) await journal.record(rows, { durable: changedState });
  }

  return { path, record, observe, close: journal.close };
}
