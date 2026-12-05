import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { openWindowsEventJournal } from '../phase2/windows-event-journal.mjs';
import { createPracticePublicTileProjection, createPracticeReplayWriter } from './practice-event-replay.mjs';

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
  const replay = createPracticeReplayWriter();
  let publicTiles = createPracticePublicTileProjection();
  let lastState;
  let lastHealthAt = -Infinity;
  let observations = 0;
  let frames = 0;
  let lastFrameIndex = null;
  let lastEventId = 0;
  let lastRunId = null;
  let lastAdvice;
  let lastOverlay;
  let lastActivity;
  let lastRack;

  function record(type, fields = {}) {
    if (type === 'target-selected') {
      replay.reset();
      publicTiles = createPracticePublicTileProjection();
      lastState = undefined;
      lastHealthAt = -Infinity;
      lastEventId = 0;
      lastRunId = null;
      lastAdvice = undefined;
      lastOverlay = undefined;
      lastActivity = undefined;
      lastRack = undefined;
    }
    return journal.record([{ ...fields, type, at: new Date(now()).toISOString() }], { durable: true });
  }

  function overlayRow({ overlay, blockedReason, frameIndex, roundId, turnId }, at) {
    if (!overlay && lastOverlay === undefined) return null;
    const presentation = overlayState(overlay, blockedReason);
    const key = JSON.stringify(presentation);
    if (key === lastOverlay) return null;
    lastOverlay = key;
    return { type: 'overlay-state', at, ...presentation, frameIndex: frameIndex ?? null, roundId, turnId };
  }

  async function recordOverlay(model) {
    const row = overlayRow(model, new Date(now()).toISOString());
    if (row) await journal.record([row]);
  }

  async function observe(model, { projected = model, observation, deferOverlay = false } = {}) {
    const timestamp = now();
    const at = new Date(timestamp).toISOString();
    const { status, blockedReason, captureControls, runId, roundId, turnId, frameIndex, events = [] } = model;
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
      rows.push({ type: 'table-event', at, event });
    }
    if (events.length) lastEventId = Math.max(lastEventId, events[0].id);
    rows.reverse();
    const offset = projected.resumedEventOffset ?? 0;
    const projectedEvents = new Map((projected.events ?? events).map(event => [event.id, event]));
    const replayEvents = rows.flatMap(row => {
      if (offset && row.event.type === 'round-start') return [];
      const event = projectedEvents.get(row.event.id + offset);
      return event ? [event] : [];
    });
    const saved = replay.capture(projected, replayEvents, observation, at);
    if (saved.snapshotId !== null) for (const row of rows) {
      row.snapshotId = saved.snapshotId;
      row.sessionId = projected.sessionId;
    }
    rows.unshift(...saved.rows);
    if (changedState) {
      rows.unshift({ type: 'capture-state', at, ...state, frameIndex: frameIndex ?? null });
      lastState = stateKey;
    }
    if (!deferOverlay) {
      const row = overlayRow(model, at);
      if (row) rows.push(row);
    }
    const decision = model.decision;
    const advice = { status: model.adviceState, roundId, turnId, activeSeat: model.activeSeat ?? null,
      recommendedSlotId: decision?.recommendedSlotId ?? null,
      historicalRecommendedSlotId: model.lastPreviewDecision?.recommendedSlotId ?? null,
      candidateCount: decision?.candidates?.length ?? null };
    const leadingIds = new Set([advice.recommendedSlotId, ...(decision?.recommendationGroups?.overall ?? [])]);
    const candidates = (decision?.candidates ?? []).map(candidate => ({
      slotId: candidate.slotId, tile: candidate.tile, legal: candidate.legal,
      shanten: candidate.offense?.shanten, ukeire: candidate.offense?.ukeire,
      tatsuQuality: candidate.offense?.tatsu?.quality, dealInRisk: candidate.dealInRisk?.level ?? null,
      nextSeatImpact: candidate.nextSeatImpact?.level ?? null, reasons: candidate.reasons,
    }));
    const leading = candidates.filter(candidate => leadingIds.has(candidate.slotId));
    const hand = model.seats?.find(seat => seat.position === 'bottom')?.hand;
    const rackKey = JSON.stringify([runId, roundId, hand]);
    if (Array.isArray(hand) && rackKey !== lastRack) {
      rows.push({ type: 'rack-snapshot', at, runId, roundId, frameIndex, tiles: hand });
      lastRack = rackKey;
    }
    const activity = model.seats?.flatMap(seat => seat.activity ?? []) ?? [];
    const activityKey = JSON.stringify([runId, roundId, activity]);
    if ((activity.length || lastActivity !== undefined) && activityKey !== lastActivity) {
      rows.push({ type: 'seat-activity-snapshot', at, runId, roundId, frameIndex, activity });
      lastActivity = activityKey;
    }
    const rack = Array.isArray(hand) ? { count: hand.length, unreadableSlots: hand.flatMap((tile, index) => tile ? [] : [index + 1]) } : null;
    const adviceKey = JSON.stringify([advice, blockedReason, candidates, rack]);
    if (advice.status && adviceKey !== lastAdvice) {
      rows.push({ type: 'advice-status', at, ...advice, frameIndex, reason: blockedReason ?? null, leading, candidates, rack });
      lastAdvice = adviceKey;
    }
    if (changedState || timestamp - lastHealthAt >= 10_000) {
      rows.push({ type: 'capture-health', at, observations, frames, lastFrameIndex, runId, roundId, turnId,
        board: model.board ?? null, geometryVersion: model.geometryVersion ?? null,
        candidateCount: model.decision?.candidates?.length ?? null });
      lastHealthAt = timestamp;
    }
    if (rows.length) await journal.record(rows, { durable: changedState });
    for (const row of saved.rows) publicTiles.push(row);
    return publicTiles.snapshot();
  }

  return { path, record, observe, recordOverlay, close: journal.close };
}
