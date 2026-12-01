import { setTimeout } from 'node:timers/promises';
import { createPracticeDisplayModel } from './practice-display-model.mjs';
import { createPracticeDisplayOverlay } from './practice-display-overlay.mjs';
import { servePracticeDisplay } from './practice-display-server.mjs';

const needsNewTarget = new Set(['capture-region-reselection-required', 'window-identity-changed', 'capture-region-outside-client']);

export async function runPracticeMonitor({ log, signal, chooseTarget, openTarget, onReady, displayPort, displayMode,
  serveDisplay = servePracticeDisplay, overlay = createPracticeDisplayOverlay(), captureIntervalMs = 100 }) {
  let display = createPracticeDisplayModel();
  let live = null;
  let displaySource = null;
  let activeTick = null;
  let change = null;
  let paused = false;
  let waitingForFrame = true;
  let targetSelectionStatus = 'required';
  let targetBlockedReason = null;
  let nextFrameIndex = 0;
  let panel;
  display.setMode(displayMode);

  function projection(model, visual = null) {
    const selecting = change?.kind === 'selectTarget';
    const blockedReason = selecting ? '正在框選牌桌。請切到目標視窗，按 Ctrl + Shift + F8 後框選。'
      : paused ? '擷取已暫停。'
      : !live ? targetBlockedReason ?? '等待框選牌桌。'
      : waitingForFrame ? '等待所選區域的新畫面。' : null;
    if (blockedReason) {
      model = { ...model, status: selecting || paused || targetBlockedReason ? 'paused' : 'waiting', blockedReason,
        frameIndex: null, frameTimeMs: null, board: null, decision: null, remainingMs: null };
      visual = null;
    }
    return { ...model, events: model.events.slice(0, 250), overlay: visual, autoAllowed: false,
      captureControls: { paused, selecting, hasTarget: live !== null, targetSelectionStatus } };
  }

  async function publish(model = display.snapshot(), frame = null, visual = null) {
    const current = projection(model, visual);
    panel.publish(current, frame);
    await log.observe(current);
  }

  async function observe(observation, source) {
    nextFrameIndex = Math.max(nextFrameIndex, observation.frame.frameIndex + 1);
    if (change || paused || signal.aborted) return;
    displaySource = source;
    waitingForFrame = false;
    const model = display.observe(observation);
    const visual = await overlay.update(source, observation, model);
    if (!change && !paused && !signal.aborted) await publish(display.snapshot(), observation.frame, visual);
  }

  async function drain(reason) {
    await activeTick?.catch(() => {});
    if (displaySource) await overlay.hide(displaySource, reason);
  }

  async function selectTarget() {
    targetSelectionStatus = 'selecting';
    await publish();
    await log.record('target-selection-start');
    await drain('capture-target-selecting');
    if (signal.aborted) return;
    try {
      const target = await chooseTarget({ signal });
      if (signal.aborted) return;
      waitingForFrame = true;
      if (!target) {
        targetSelectionStatus = 'cancelled';
        await log.record('target-selection-cancelled');
        return;
      }
      const replacement = openTarget(target, { initialFrameIndex: nextFrameIndex, onObservation: observe });
      replacement.setAutoEnabled(false);
      live?.close();
      live = replacement;
      const mode = display.snapshot().mode;
      display = createPracticeDisplayModel();
      display.setMode(mode);
      displaySource = null;
      paused = false;
      targetSelectionStatus = 'selected';
      targetBlockedReason = null;
      await log.record('target-selected', { target });
    } catch (error) {
      if (signal.aborted) return;
      waitingForFrame = true;
      targetSelectionStatus = 'failed';
      await log.record('target-selection-error', { reason: error.message });
    }
  }

  async function command(update) {
    if (signal.aborted || !update || typeof update !== 'object' || Array.isArray(update) || Object.keys(update).length !== 1)
      throw new Error('控制指令無效。');
    if (change) throw new Error('請等目前的擷取設定完成。');
    const [kind] = Object.keys(update);
    if (!((kind === 'selectTarget' && update.selectTarget === true) ||
        (kind === 'capturePaused' && typeof update.capturePaused === 'boolean' && live) ||
        (kind === 'mode' && ['attached', 'side'].includes(update.mode)))) throw new Error('這個控制在本次擷取中無法使用。');
    const request = { kind };
    change = request;
    request.task = (async () => {
      if (kind === 'selectTarget') {
        await selectTarget();
      } else if (kind === 'capturePaused') {
        paused = update.capturePaused;
        waitingForFrame = true;
        await drain(paused ? 'capture-paused' : 'capture-resumed');
        await log.record(paused ? 'capture-paused' : 'capture-resumed');
      } else {
        await activeTick?.catch(() => {});
        display.setMode(update.mode);
        if (update.mode === 'side' && displaySource) await overlay.hide(displaySource);
      }
    })();
    try {
      await request.task;
    } finally {
      if (change === request) change = null;
      if (!signal.aborted) await publish();
    }
    return { updated: true };
  }

  let failure = null;
  try {
    await log.record('session-start', { mode: displayMode, source: 'windows-manual-monitor' });
    const initial = projection(display.snapshot());
    panel = await serveDisplay({ port: displayPort, initial, command });
    await log.observe(initial);
    onReady({ boardDisplay: panel.url, monitorLog: log.path });
    while (!signal.aborted) {
      const startedAt = performance.now();
      if (live && !paused && !change) {
        const target = live;
        activeTick = target.tick();
        try {
          await activeTick;
        } catch (error) {
          if (!signal.aborted && !change && !paused) {
            await drain(error.message).catch(() => {});
            if (!signal.aborted && !change && !paused && live === target) {
              waitingForFrame = false;
              if (needsNewTarget.has(error.message)) {
                target.close();
                live = null;
                displaySource = null;
                targetSelectionStatus = 'required';
                targetBlockedReason = error.message;
              }
              await publish(display.block(error.message));
            }
          }
        } finally {
          activeTick = null;
        }
      }
      await setTimeout(Math.max(1, captureIntervalMs - (performance.now() - startedAt)), null, { signal }).catch(error => {
        if (!signal.aborted) throw error;
      });
    }
  } catch (error) {
    failure = error;
    await log.record('session-error', { reason: error.message }).catch(() => {});
  } finally {
    await change?.task.catch(() => {});
    await drain('capture-stopped').catch(() => {});
    try {
      live?.close();
      await panel?.close();
    } finally {
      try { await log.record('session-end', { failure: failure?.message ?? null }); }
      finally { await log.close(); }
    }
  }
  if (failure) throw failure;
}
