import { setTimeout } from 'node:timers/promises';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createPracticeDisplayModel } from './practice-display-model.mjs';
import { createPracticeDisplayOverlay } from './practice-display-overlay.mjs';
import { servePracticeDisplay } from './practice-display-server.mjs';
import { createPracticeResume } from './practice-resume.mjs';
import { readPracticeReplayEvent } from './practice-event-replay.mjs';
import { createPracticeRoundFrames } from './practice-round-frames.mjs';
import { createPracticeDiscardDiagnostics } from './practice-discard-diagnostics.mjs';

const resizeRequired = 'capture-region-reselection-required';
const needsNewTarget = new Set([resizeRequired, 'window-identity-changed', 'capture-region-outside-client']);
const temporaryBackground = new Set(['window-not-foreground', 'capture-region-occluded', 'window-hidden-or-minimized']);
const temporaryRecoveryFailure = new Set([...temporaryBackground, resizeRequired, 'capture-geometry-changed',
  'capture-region-outside-client', 'capture-region-not-on-one-monitor']);
const incompleteBoardHint = '已取得畫面，未辨識到完整桌框。請重新框選整個牌桌。';
const recoveryLimit = 6;
const recoveryDelayMs = 250;
const recoveryWindowMs = 12000;

function validHiddenSeats(seats) {
  return Array.isArray(seats) && seats.length <= 4 && new Set(seats).size === seats.length &&
    seats.every(seat => ['bottom', 'left', 'top', 'right'].includes(seat));
}

function validOverlayPositions(positions) {
  return positions && typeof positions === 'object' && !Array.isArray(positions) &&
    Object.entries(positions).every(([seat, point]) => ['bottom', 'left', 'top', 'right'].includes(seat) &&
      Array.isArray(point) && point.length === 2 && point.every(Number.isFinite) &&
      point[0] >= 0 && point[0] <= 1 - 182 / 784 &&
      point[1] >= 0 && point[1] <= 1 - 88 / 784);
}

export async function runPracticeMonitor({ log, signal, chooseTarget, openTarget, onReady, displayPort, displayMode,
  initialTarget = null, allowAuto = false, validateTarget = async () => true, recoverTarget,
  serveDisplay = servePracticeDisplay, overlay = createPracticeDisplayOverlay(), captureIntervalMs = 100 }) {
  const resume = createPracticeResume(log.path);
  const roundFrames = createPracticeRoundFrames(log.path);
  const discardDiagnostics = process.env.OPEN_MAHJONG_AUDIT_DISCARD_GAPS === '1'
    ? createPracticeDiscardDiagnostics(log) : null;
  let frameArchiveError;
  let previousDiscards = {};
  const previousLog = process.env.OPEN_MAHJONG_PREVIOUS_DISCARD_LOG;
  if (previousLog) {
    const seats = { 我: 'bottom', 上家: 'left', 對家: 'top', 下家: 'right' };
    const honors = { 東: 'E', 南: 'S', 西: 'W', 北: 'N', 中: 'C', 發: 'F', 白板: 'P' };
    const suits = { 萬: 'm', 筒: 'p', 條: 's' };
    for (const line of (await readFile(previousLog, 'utf8')).trim().split(/\r?\n/u)) {
      const event = JSON.parse(line).event;
      const match = event?.type === 'discard' && /^(我|上家|對家|下家)捨牌 (東|南|西|北|中|發|白板|[1-9][萬筒條])$/u.exec(event.label);
      if (!match) continue;
      const [, seat, face] = match;
      const tile = honors[face] ?? face[0] + suits[face[1]];
      (previousDiscards[seats[seat]] ??= []).push({ id: 'previous/' + event.id, kind: 'discard', tiles: [tile], timeMs: event.timeMs });
    }
  }
  let display = createPracticeDisplayModel();
  let live = null;
  let activeTarget = null;
  let displaySource = null;
  let activeTick = null;
  let change = null;
  let recovery = null;
  let recoveredWithoutFrame = false;
  let paused = false;
  let waitingForFrame = true;
  let targetSelectionStatus = 'required';
  let targetBlockedReason = null;
  let autoEnabled = false;
  let strategyPreference = 'balanced';
  let overlayEnabled = true;
  let overlayPositions = {};
  let overlayHiddenSeats = [];
  const overlayPositionPath = log.path && join(dirname(dirname(log.path)), 'overlay-positions.json');
  if (overlayPositionPath) {
    const savedPositions = await readFile(overlayPositionPath, 'utf8').then(JSON.parse).catch(() => null);
    const positions = savedPositions?.positions ?? savedPositions;
    if (validOverlayPositions(positions)) {
      overlayPositions = positions;
      overlayHiddenSeats = validHiddenSeats(savedPositions?.hidden) ? savedPositions.hidden : [];
      overlay.setPositions?.(positions, overlayHiddenSeats);
    }
  }
  let captureMode = 'window';
  let nativeArmed = false;
  let settlementVisible = false;
  let inputNeedsReselect = false;
  let unrecognizedBoardFrames = 0;
  let nextFrameIndex = 0;
  let lastOcclusion = null;
  let viewerEpoch = 0;
  let panel;
  display.setMode(displayMode);

  function autoAllowed() {
    return allowAuto && live !== null && !recovery && !paused && !settlementVisible && !inputNeedsReselect && !signal.aborted;
  }

  function setNativeAuto(enabled) {
    if (nativeArmed === enabled) return;
    live?.setAutoEnabled(enabled);
    nativeArmed = enabled;
  }

  function setAutoEnabled(enabled) {
    if (autoEnabled === enabled) return;
    if (!enabled) setNativeAuto(false);
    autoEnabled = enabled;
    display.setAutoEnabled(enabled);
  }

  async function disarm(reason) {
    if (!autoEnabled) return;
    setAutoEnabled(false);
    await log.record('auto-disabled', { reason });
  }

  let stoppingAuto;
  const stopAuto = () => { stoppingAuto = disarm('capture-stopped').catch(() => {}); };
  signal.addEventListener('abort', stopAuto, { once: true });

  function projection(model, visual = null) {
    const selecting = change?.kind === 'selectTarget';
    const blockedReason = selecting ? '請從視窗清單選擇牌桌，拖曳框選後放開滑鼠。'
      : paused ? '擷取已暫停。'
      : recovery ? '偵測到視窗大小變更，正在重新定位牌桌。'
      : !live ? targetBlockedReason ?? '等待框選牌桌。'
      : waitingForFrame ? '等待所選區域的新畫面。' : null;
    if (blockedReason) {
      model = { ...model, status: selecting || paused || targetBlockedReason ? 'paused' : 'waiting', blockedReason,
        frameIndex: null, frameTimeMs: null, board: null, decision: null, remainingMs: null,
        activeSeat: null, adviceState: selecting || paused || targetBlockedReason ? 'blocked' : 'waiting-table' };
      visual = null;
    } else if (unrecognizedBoardFrames >= 4) {
      model = { ...model, blockedReason: incompleteBoardHint };
    }
    const autoHint = allowAuto && (inputNeedsReselect ? '上次自動點牌未確認，請重新框選牌桌。'
      : settlementVisible ? '本局已結算。請在練習桌開啟下一局後再啟用。'
      : autoEnabled && !nativeArmed ? '自動點牌已待命，切回已框選的練習桌後會開始。'
      : null);
    return { ...model, events: model.events.slice(0, 250), overlay: visual, autoAllowed: !selecting && autoAllowed(),
      autoHint: autoHint || null,
      practiceControls: { strategyPreference, overlayEnabled, overlayPositions, overlayHiddenSeats, captureMode }, previousDiscards,
      captureControls: { paused, selecting, hasTarget: live !== null && !recovery,
        targetSelectionStatus: selecting ? 'selecting' : recovery ? 'recovering' : targetSelectionStatus } };
  }

  async function publish(model = display.snapshot(), frame = null, visual = null, observation, source) {
    const current = projection(model, visual);
    const restored = resume.project(current);
    const renderOverlay = Boolean(observation && source && overlayEnabled);
    const eventState = await log.observe(current, { projected: restored, observation, deferOverlay: renderOverlay });
    const viewModel = { ...restored, ...(restored.roundId && eventState) };
    if (renderOverlay && !change && !paused && !signal.aborted) {
      viewModel.overlay = await overlay.update(source, observation, viewModel);
      await log.recordOverlay({ ...current, overlay: viewModel.overlay });
    }
    if (!renderOverlay || (!change && !paused && !signal.aborted)) panel.publish(viewModel, frame);
    await resume.save(current, restored).catch(error =>
      log.record('resume-save-error', { reason: error.message }).catch(() => {}));
  }

  async function observe(observation, source) {
    nextFrameIndex = Math.max(nextFrameIndex, observation.frame.frameIndex + 1);
    const foreground = observation.frame.geometry.foreground === true;
    const { family, board } = observation.view;
    settlementVisible = family === 'settlement' || observation.table.state.observation === 'settlement' ||
      observation.events.some(event => event.type === 'settlement');
    // Check safety even while a display command is draining the current tick.
    if (settlementVisible) await disarm('settlement-observed');
    else if (nativeArmed && family === 'obscured') await disarm('window-not-foreground');
    else if (nativeArmed && !foreground) {
      if (captureMode === 'window') setNativeAuto(false);
      else await disarm('window-not-foreground');
    }
    if ((change && change.kind !== 'autoEnabled') || paused || signal.aborted) return;

    displaySource = source;
    waitingForFrame = false;
    const foregroundBoard = foreground && Boolean(board) && !['unknown', 'obscured', 'settlement'].includes(family);
    if (board && (foreground || captureMode === 'window') && !['unknown', 'obscured'].includes(family)) {
      recoveredWithoutFrame = false;
    }
    unrecognizedBoardFrames = foreground && !board && family === 'unknown' ? unrecognizedBoardFrames + 1 : 0;
    if (autoEnabled && !nativeArmed && foregroundBoard && !change) {
      await log.record('auto-started', { frameIndex: observation.frame.frameIndex });
      if (autoEnabled && !change && !paused && !signal.aborted) setNativeAuto(true);
    }
    discardDiagnostics?.observe(observation);
    const model = display.observe(observation);
    if (!change && !paused && !signal.aborted) await publish(model, observation.frame, null, observation, source);
    try {
      await roundFrames.observe(observation);
      frameArchiveError = undefined;
    } catch (error) {
      if (frameArchiveError !== error.message) {
        frameArchiveError = error.message;
        await log.record('round-frame-archive-error', { reason: error.message }).catch(() => {});
      }
    }
  }

  async function drain(reason) {
    await activeTick?.catch(() => {});
    await live?.discardBufferedCapture?.();
    if (displaySource) await overlay.hide(displaySource, reason);
  }

  async function installTarget(target, { installSignal = signal, canInstall = () => true, recovered = false, alreadySelected = false, reset = false } = {}) {
    const valid = alreadySelected || await validateTarget(target, { signal: installSignal });
    if (installSignal.aborted || !canInstall()) return false;
    if (!valid) throw new Error('選取的畫面不是可用的練習桌。');
    await resume.select(target, reset);
    const replacement = openTarget(target, { initialFrameIndex: nextFrameIndex, onObservation: observe, captureMode,
      ...(allowAuto && { recordActionIntent: intent => log.record('action-intent', { intent }) }) });
    replacement.setAutoEnabled(false);
    replacement.setStrategyPreference?.(strategyPreference);
    live?.close();
    live = replacement;
    activeTarget = target;
    recoveredWithoutFrame = recovered;
    const mode = display.snapshot().mode;
    display = createPracticeDisplayModel();
    display.setMode(mode);
    displaySource = null;
    paused = false;
    waitingForFrame = true;
    settlementVisible = inputNeedsReselect = false;
    unrecognizedBoardFrames = 0;
    targetSelectionStatus = 'selected';
    targetBlockedReason = null;
    await log.record('target-selected', { target });
    return true;
  }

  function cancelRecovery() {
    const request = recovery;
    if (!request) return;
    recovery = null;
    request.cancel.abort();
  }

  function startRecovery(previous) {
    const request = { cancel: new AbortController() };
    recovery = request;
    const probeSignal = AbortSignal.any([signal, request.cancel.signal, AbortSignal.timeout(recoveryWindowMs)]);
    const aborted = Promise.withResolvers();
    const stopProbe = () => aborted.resolve(null);
    probeSignal.addEventListener('abort', stopProbe, { once: true });
    const current = () => recovery === request && !probeSignal.aborted && change?.kind !== 'selectTarget';
    const previousRegion = { ...previous.region };
    const { handle, processId } = previous;
    const sameWindow = candidate => candidate.handle === handle && (processId == null || candidate.processId === processId);
    const run = async () => {
      let reason = 'practice-board-not-found';
      try {
        await log.record('target-recovery-start', { previousRegion });
        for (let attempt = 1; attempt <= recoveryLimit && current(); attempt++) {
          let target;
          try {
            target = await Promise.race([recoverTarget(previous, { signal: probeSignal, captureMode }), aborted.promise]);
          } catch (error) {
            reason = error.message;
            if (!temporaryRecoveryFailure.has(reason)) break;
          }
          if (!current()) return;
          if (target) {
            if (!sameWindow(target)) { reason = 'window-identity-changed'; break; }
            if (await installTarget(target, { installSignal: probeSignal, canInstall: current, recovered: true })) {
              await log.record('target-auto-recovered', { previousRegion, region: target.region, attempt });
              return;
            }
          }
          if (attempt < recoveryLimit) await setTimeout(recoveryDelayMs, null, { signal: probeSignal }).catch(() => {});
        }
      } catch (error) {
        reason = error.message;
      } finally {
        probeSignal.removeEventListener('abort', stopProbe);
        if (recovery === request && !signal.aborted) {
          recovery = null;
          if (!live) {
            targetBlockedReason = '未能依新大小定位牌桌，請重新框選完整牌桌。';
            await log.record('target-recovery-unavailable', { reason: probeSignal.aborted ? 'recovery-timeout' : reason });
          }
          if (!change && !signal.aborted) await publish();
        }
      }
    };
    void run().catch(error => log.record('target-recovery-error', { reason: error.message }).catch(() => {}));
  }

  async function selectTarget() {
    cancelRecovery();
    await disarm('capture-target-selecting');
    unrecognizedBoardFrames = 0;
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
      await installTarget(target);
    } catch (error) {
      if (signal.aborted) return;
      waitingForFrame = true;
      targetSelectionStatus = 'failed';
      await log.record('target-selection-error', { reason: error.message });
    }
  }

  async function tick(target) {
    try {
      const result = await target.tick();
      const action = result?.action;
      const needsRecovery = action?.inputStatus === 'unconfirmed' || action?.reason === 'action-journal-unavailable';
      if (!action?.intentId && !needsRecovery) return;
      if (needsRecovery) {
        inputNeedsReselect = true;
        await disarm(action.reason ?? 'input-unconfirmed');
      }
      await log.record(action.performed ? 'action' : 'action-outcome', { action });
      const model = display.recordAction(action);
      const visual = action.performed && displaySource ? await overlay.hide(displaySource, 'operation-sent') : null;
      if (!paused && !change && !signal.aborted) await publish(model, result.frame, visual);
    } catch (error) {
      unrecognizedBoardFrames = 0;
      if (nativeArmed || !temporaryBackground.has(error.message)) await disarm('capture-error');
      throw error;
    }
  }

  async function command(update) {
    if (signal.aborted || !update || typeof update !== 'object' || Array.isArray(update) || Object.keys(update).length !== 1)
      throw new Error('控制指令無效。');
    if (change) throw new Error('請等目前的擷取設定完成。');
    const [kind] = Object.keys(update);
    const positions = update.overlayPositions?.positions ?? update.overlayPositions;
    const hidden = update.overlayPositions?.hidden ?? [];
    if (!((kind === 'selectTarget' && update.selectTarget === true) ||
        (kind === 'restartMonitoring' && update.restartMonitoring === true && activeTarget && live && !recovery) ||
        (kind === 'captureMode' && ['screen', 'window'].includes(update.captureMode) && typeof live?.setCaptureMode === 'function' && !recovery) ||
        (kind === 'capturePaused' && typeof update.capturePaused === 'boolean' && live) ||
        (kind === 'autoEnabled' && allowAuto && typeof update.autoEnabled === 'boolean' && live) ||
        (kind === 'strategyPreference' && typeof live?.setStrategyPreference === 'function' &&
          ['offense', 'balanced', 'defense'].includes(update.strategyPreference)) ||
        (kind === 'overlayEnabled' && typeof update.overlayEnabled === 'boolean') ||
        (kind === 'overlayPositions' && validOverlayPositions(positions) && validHiddenSeats(hidden) && typeof overlay.setPositions === 'function') ||
        (kind === 'mode' && ['attached', 'side'].includes(update.mode)))) throw new Error('這個控制在本次擷取中無法使用。');
    const request = { kind };
    change = request;
    request.task = (async () => {
      if (kind === 'selectTarget') {
        await selectTarget();
      } else if (kind === 'restartMonitoring') {
        await disarm('monitor-restarted');
        await drain('capture-paused');
        await installTarget(activeTarget, { alreadySelected: true, reset: true });
        previousDiscards = {};
        await log.record('monitor-restarted');
      } else if (kind === 'captureMode' && update.captureMode !== captureMode) {
        await disarm('capture-mode-changed');
        await drain('capture-paused');
        captureMode = update.captureMode;
        live.setCaptureMode(captureMode);
        await log.record('capture-mode-changed', { captureMode });
      } else if (kind === 'captureMode') {
        return;
      } else if (kind === 'capturePaused') {
        paused = update.capturePaused;
        waitingForFrame = true;
        unrecognizedBoardFrames = 0;
        await disarm('capture-paused');
        await drain(paused ? 'capture-paused' : 'capture-resumed');
        await log.record(paused ? 'capture-paused' : 'capture-resumed');
      } else if (kind === 'autoEnabled') {
        if (!update.autoEnabled) {
          await disarm('manual');
        } else {
          const epoch = viewerEpoch;
          await activeTick?.catch(() => {});
          if (!autoAllowed()) throw new Error('目前無法啟用自動點牌，請確認已框選練習桌並開始新局。');
          if (!autoEnabled) {
            await log.record('auto-enabled');
            if (!signal.aborted && epoch === viewerEpoch) setAutoEnabled(true);
          }
        }
      } else if (kind === 'strategyPreference') {
        await disarm('strategy-changed');
        await activeTick?.catch(() => {});
        live.setStrategyPreference(update.strategyPreference);
        strategyPreference = update.strategyPreference;
        display.resetAdvice();
        await log.record('strategy-preference', { strategyPreference });
      } else if (kind === 'overlayPositions') {
        await activeTick?.catch(() => {});
        if (overlayPositionPath) {
          await writeFile(overlayPositionPath + '.tmp', JSON.stringify({ positions, hidden }));
          await rename(overlayPositionPath + '.tmp', overlayPositionPath);
        }
        overlayPositions = positions;
        overlayHiddenSeats = hidden;
        overlay.setPositions(positions, hidden);
      } else if (kind === 'overlayEnabled') {
        await activeTick?.catch(() => {});
        overlayEnabled = update.overlayEnabled;
        if (!overlayEnabled && displaySource) await overlay.hide(displaySource);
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
    await log.record('session-start', { mode: displayMode, source: allowAuto ? 'windows-practice-monitor' : 'windows-manual-monitor' });
    if (initialTarget) await installTarget(initialTarget);
    const initial = projection(display.snapshot());
    const logDirectory = log.path ? dirname(log.path) : null;
    panel = await serveDisplay({ port: displayPort, initial, command,
      replayEvent: (sessionId, eventId) => readPracticeReplayEvent(log.path, sessionId, eventId),
      recordingDirectory: logDirectory && join(logDirectory, 'recordings'),
      recordingPreference: logDirectory && join(dirname(logDirectory), 'debug-recording.enabled'),
      onNoViewers() {
      viewerEpoch++;
      void disarm('panel-disconnected').catch(() => {});
    } });
    await log.observe(initial);
    onReady({ boardDisplay: panel.url, monitorLog: log.path });
    while (!signal.aborted) {
      const startedAt = performance.now();
      if (live && !paused && !change && !recovery) {
        const target = live;
        activeTick = tick(target);
        try {
          await activeTick;
          lastOcclusion = null;
        } catch (error) {
          if (!signal.aborted && !change && !paused) {
            if (error.captureDetails?.overlayRetained !== true) await drain(error.message).catch(() => {});
            if (!signal.aborted && !change && !paused && live === target) {
              const occlusion = error.captureDetails;
              if (error.message === 'capture-region-occluded' && occlusion && occlusion.window !== lastOcclusion) {
                await log.record('capture-occluder', { reason: error.message, ...occlusion });
                lastOcclusion = occlusion?.window;
              }
              waitingForFrame = false;
              if (needsNewTarget.has(error.message)) {
                const previous = activeTarget;
                target.close();
                live = null;
                activeTarget = null;
                displaySource = null;
                targetSelectionStatus = 'required';
                targetBlockedReason = error.message;
                if (error.message === resizeRequired && typeof recoverTarget === 'function' && previous) {
                  targetBlockedReason = '視窗大小已變更，請重新框選完整牌桌。';
                  if (!recoveredWithoutFrame) startRecovery(previous);
                }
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
    signal.removeEventListener('abort', stopAuto);
    cancelRecovery();
    await disarm('capture-stopped').catch(() => {});
    await stoppingAuto;
    await change?.task.catch(() => {});
    await drain('capture-stopped').catch(() => {});
    await discardDiagnostics?.flush();
    try {
      live?.close();
      await panel?.close();
    } finally {
      try {
        await log.record('session-end', { failure: failure?.message ?? null });
      }
      finally { await log.close(); }
    }
  }
  if (failure) throw failure;
}
