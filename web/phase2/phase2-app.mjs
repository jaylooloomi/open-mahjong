import { mountPhaseTwoInterface } from './phase2-interface.mjs';
import { createPhaseTwoVision } from '../../src/phase2/phase2-vision.mjs';
import {
  compileStrategyProfile, createStrategyRuntime, DEFAULT_STRATEGY_PROFILE, loadStrategySelection, saveStrategySelection,
} from '../../src/phase2/phase2-strategy.mjs';
import { phaseTwoAdviceDeadline } from '../../src/phase2/phase2-contract.mjs';
import { createOpponentWaitTracker } from '../../src/phase2/phase2-opponent-waits.mjs';

export function frameAtMediaTime(frameTimes, mediaTimeMs) {
  let lower = 0;
  let upper = frameTimes.length;
  while (lower < upper) {
    const middle = (lower + upper) >>> 1;
    if (frameTimes[middle] < mediaTimeMs) lower = middle + 1;
    else upper = middle;
  }
  const candidates = [lower - 1, lower].filter(index => index >= 0 && index < frameTimes.length);
  const index = candidates.reduce((closest, candidate) => closest === null ||
    Math.abs(frameTimes[candidate] - mediaTimeMs) < Math.abs(frameTimes[closest] - mediaTimeMs) ? candidate : closest, null);
  return index !== null && Math.abs(frameTimes[index] - mediaTimeMs) <= 2 ? index : null;
}

// Keep at most one already-presented frame waiting for a decode. When the
// active decode finishes, the newest observation can run without another callback.
export function createPresentedFrameQueue(onFrame, onBusy) {
  const minimumSpacingMs = 30;
  let latest = null;
  let busy = false;
  let lastTimeMs = -Infinity;
  return {
    async present(frame) {
      if (frame.mediaTimeMs - lastTimeMs < minimumSpacingMs) return;
      latest = frame;
      if (busy) {
        onBusy();
        return;
      }
      busy = true;
      try {
        while (latest) {
          const next = latest;
          latest = null;
          lastTimeMs = next.mediaTimeMs;
          await onFrame(next);
        }
      } finally {
        busy = false;
      }
    },
    clear() { latest = null; },
  };
}

async function launch(root) {
  const response = await fetch('/phase2-config');
  if (!response.ok) throw new Error('無法取得本機影片設定。');
  const config = await response.json();
  const profile = config.strategyMarkdown ? await compileStrategyProfile(config.strategyMarkdown) : DEFAULT_STRATEGY_PROFILE;
  const observations = [];
  const actionLog = [];
  const waitReports = [];
  const sampling = { captured: 0, recognized: 0, busy: 0, missingLocator: 0, expired: 0, errors: [] };
  let selectedStyle = loadStrategySelection(localStorage, profile);
  let pendingStyle = null;
  let active;

  function syncStrategy() {
    if (!active) return;
    const status = active.strategy.status();
    view.setStrategy({ ...status, name: status.styleName, version: status.strategyVersion });
  }

  async function recognize(run, frame) {
    if (active !== run || frame.runId !== run.id) return;
    const frameIndex = frameAtMediaTime(config.frameTimesMs, frame.mediaTimeMs);
    if (frameIndex === null) {
      sampling.missingLocator++;
      return;
    }
    sampling.captured++;
    const signal = run.cancel.signal;
    try {
      const response = await fetch('/phase2-frame', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ index: frameIndex }), signal,
      });
      if (!response.ok) throw new Error((await response.json()).error);
      const observation = await response.json();
      const session = view.readSession();
      if (signal.aborted || active !== run || !session.playing || session.frame?.geometryVersion !== frame.geometryVersion) return;
      const availableAtMs = view.now();
      const messages = run.vision.push({
        source: { timeMs: config.frameTimesMs[frameIndex], frameIndex }, observedAtMs: frame.observedAtMs, availableAtMs,
        geometry: { version: frame.geometryVersion, width: config.width, height: config.height }, observation,
      });
      sampling.recognized++;
      for (const message of messages) {
        if (message.type === 'table' && message.turn.canDiscard && message.turnId !== run.latestTurn) {
          run.latestTurn = message.turnId;
          if (pendingStyle !== null) {
            run.strategy.setStyle(pendingStyle);
            pendingStyle = null;
          }
        }
        if (message.type !== 'table') observations.push(message);
        run.strategy.observe(message);
        view.receiveObservation(message);
        const cutoff = message.type === 'table' ? phaseTwoAdviceDeadline(message) : null;
        if (cutoff === null || message.turn.candidateSlots === null) continue;
        const beforeStrategy = view.now();
        if (beforeStrategy > cutoff || beforeStrategy === message.turn.deadlineAtMs) {
          sampling.expired++;
          continue;
        }
        const decision = run.strategy.recommend(message, beforeStrategy);
        if (decision) {
          const computedAtMs = view.now();
          if (computedAtMs > cutoff || computedAtMs === message.turn.deadlineAtMs) {
            sampling.expired++;
            continue;
          }
          syncStrategy();
          view.receiveDecision({ ...decision, computedAtMs }, message);
        }
      }
      syncStrategy();
      // Wait estimates are observational and independent of action authorization.
      for (const message of messages) {
        const report = run.waits.observe(message);
        if (report) {
          waitReports.push(report);
          view.setOpponentWaits(report);
        }
      }
    } catch (error) {
      if (error.name === 'AbortError') return;
      if (sampling.errors.length < 30) sampling.errors.push(error.message);
      throw error;
    }
  }

  const view = mountPhaseTwoInterface(root, {
    onRun({ runId, mediaId }) {
      active?.cancel.abort();
      active?.frames.clear();
      const run = {
        id: runId, cancel: new AbortController(), latestTurn: null,
        strategy: createStrategyRuntime(profile, selectedStyle, { calibrationModel: config.calibrationModel }),
        waits: createOpponentWaitTracker({ calibrationModel: config.calibrationModel }),
        vision: createPhaseTwoVision({
          runId, mediaId, matchId: mediaId, originalOffsetMs: config.originalOffsetMs,
          originalOffsetFrame: config.originalOffsetFrame,
        }),
      };
      run.frames = createPresentedFrameQueue(frame => recognize(run, frame), () => sampling.busy++);
      active = run;
      pendingStyle = null;
      syncStrategy();
    },
    onFrame(frame) {
      if (active?.id === frame.runId) return active.frames.present(frame);
    },
    onStrategyMode({ mode }) {
      active?.strategy.setMode(mode);
      syncStrategy();
    },
    onStrategyStyle({ styleName }) {
      saveStrategySelection(localStorage, profile, styleName);
      selectedStyle = styleName;
      pendingStyle = styleName;
    },
    onMockAction(action) { actionLog.push(action); },
    onAdviceDisplayed({ decision }) {
      root.dispatchEvent(new CustomEvent('phase2-advice-displayed', { bubbles: true, detail: decision }));
    },
  });

  view.setStyleOptions({ styles: Object.keys(profile.styles), selected: selectedStyle });
  view.video.addEventListener('pause', () => {
    if (!active) return;
    active.frames.clear();
    active.cancel.abort();
    active.cancel = new AbortController();
  });
  window.phaseTwo = Object.freeze({
    now: view.now,
    evidence() { return { session: view.readSession(), sampling, observations, actions: actionLog }; },
    waitEvidence() { return waitReports; },
  });
  await view.open({ src: config.videoUrl, mediaId: config.mediaId });
}

const root = globalThis.document?.querySelector('#phase2');
if (root) launch(root).catch(error => {
  root.textContent = error.message;
  root.setAttribute('role', 'alert');
  console.error(error);
});
