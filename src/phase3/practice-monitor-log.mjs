import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { openWindowsEventJournal } from '../phase2/windows-event-journal.mjs';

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

  function record(type, fields = {}) {
    if (type === 'target-selected') {
      lastState = undefined;
      lastHealthAt = -Infinity;
      lastEventId = 0;
      lastRunId = null;
    }
    return journal.record([{ ...fields, type, at: new Date(now()).toISOString() }], { durable: true });
  }

  async function observe(model) {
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
      const { id, type, frameIndex, timeMs, roundId, turnId, label, detail } = event;
      rows.push({ type: 'table-event', at, event: { id, type, frameIndex, timeMs, roundId, turnId, label, detail } });
    }
    if (events.length) lastEventId = Math.max(lastEventId, events[0].id);
    rows.reverse();
    if (changedState) {
      rows.unshift({ type: 'capture-state', at, ...state, frameIndex: frameIndex ?? null });
      lastState = stateKey;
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
