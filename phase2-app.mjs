import { mountPhaseTwoInterface } from './phase2-interface.mjs';
import { createPhaseTwoVision } from './phase2-vision.mjs';
import {
  compileStrategyProfile, createStrategyRuntime, DEFAULT_STRATEGY_PROFILE, loadStrategySelection, saveStrategySelection,
} from './phase2-strategy.mjs';
import { phaseTwoAdviceDeadline } from './phase2-contract.mjs';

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

async function launch(root) {
  const response = await fetch('/phase2-config');
  if (!response.ok) throw new Error('無法取得本機影片設定。');
  const config = await response.json();
  const profile = config.strategyMarkdown ? await compileStrategyProfile(config.strategyMarkdown) : DEFAULT_STRATEGY_PROFILE;
  const observations = [];
  const actionLog = [];
  const sampling = { captured: 0, recognized: 0, busy: 0, missingLocator: 0, expired: 0, errors: [] };
  let selectedStyle = loadStrategySelection(localStorage, profile);
  let pendingStyle = null;
  let active;

  function syncStrategy() {
    if (!active) return;
    const status = active.strategy.status();
    view.setStrategy({ ...status, name: status.styleName, version: status.strategyVersion });
  }

  async function recognize(frame) {
    const run = active;
    if (!run || frame.runId !== run.id || frame.mediaTimeMs - run.lastTimeMs < (run.partialHand ? 10 : 45)) return;
    if (run.pending) {
      sampling.busy++;
      // A briefly obscured hand benefits from a few more already presented
      // frames. Bound the queue so normal playback does not lag behind.
      if (run.partialHand) {
        run.queued.push(frame);
        if (run.queued.length > 3) run.queued.shift();
      }
      return;
    }
    const frameIndex = frameAtMediaTime(config.frameTimesMs, frame.mediaTimeMs);
    if (frameIndex === null) {
      sampling.missingLocator++;
      return;
    }
    run.lastTimeMs = frame.mediaTimeMs;
    run.pending = true;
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
        if (message.type === 'table') {
          run.partialHand = message.turn.canDiscard === true &&
            (message.turn.candidateSlots?.some(slot => slot.tile === null) ?? true);
          if (!run.partialHand) run.queued.length = 0;
        }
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
    } catch (error) {
      if (error.name === 'AbortError') return;
      if (sampling.errors.length < 30) sampling.errors.push(error.message);
      throw error;
    } finally {
      run.pending = false;
      if (active === run && !signal.aborted && run.queued.length) await recognize(run.queued.shift());
    }
  }

  const view = mountPhaseTwoInterface(root, {
    onRun({ runId, mediaId }) {
      active?.cancel.abort();
      active = {
        id: runId, cancel: new AbortController(), lastTimeMs: -Infinity, pending: false, latestTurn: null,
        partialHand: false, queued: [],
        strategy: createStrategyRuntime(profile, selectedStyle),
        vision: createPhaseTwoVision({
          runId, mediaId, matchId: mediaId, originalOffsetMs: config.originalOffsetMs,
          originalOffsetFrame: config.originalOffsetFrame,
        }),
      };
      pendingStyle = null;
      syncStrategy();
    },
    onFrame: recognize,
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
    active.cancel.abort();
    active.cancel = new AbortController();
    active.queued.length = 0;
  });
  window.phaseTwo = Object.freeze({
    now: view.now,
    evidence() { return { session: view.readSession(), sampling, observations, actions: actionLog }; },
  });
  await view.open({ src: config.videoUrl, mediaId: config.mediaId });
}

const root = globalThis.document?.querySelector('#phase2');
if (root) launch(root).catch(error => {
  root.textContent = error.message;
  root.setAttribute('role', 'alert');
  console.error(error);
});
