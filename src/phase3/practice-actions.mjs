const controlNames = new Map([
  ['play', 'open-table'], ['start', 'start'], ['pass', 'pass'], ['chi', 'chi'], ['peng', 'peng'],
  ['kong', 'kong'], ['hu', 'hu'], ['ting', 'ting'], ['cancel-ting', 'cancel-ting'],
  ['claim-variant', 'chi-option'], ['back', 'back'], ['next-round', 'next-round'],
]);

function actionableBounds(bounds, frame) {
  if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isSafeInteger)) return false;
  const [x, y, width, height] = bounds;
  return x >= 0 && y >= 0 && width > 0 && height > 0 && x + width <= frame.width && y + height <= frame.height;
}

const blocked = reason => ({ performed: false, reason });

// Consumes only current visual intent. The separate acceptance witness can
// verify the result after dispatch and has no way to supply an input here.
export function createPracticeActionRunner(source, { now = () => performance.now(), onIntent } = {}) {
  let enabled = false;
  let candidate = null;
  let pending = null;
  let step = 0;
  let inProgress = false;
  let version = 0;

  return {
    setEnabled(value) {
      enabled = value === true;
      version++;
      candidate = null;
      source.setAutoEnabled(enabled);
    },
    async tick(frame, screen, intent) {
      if (inProgress) return blocked('practice-action-in-progress');
      if (pending) {
        if (pending.uncertain) return blocked('practice-input-unconfirmed');
        if (!screen || screen === pending.screen || pending.geometry !== frame?.geometry?.version ||
            !frame?.geometry.foreground || frame.frameIndex <= pending.frameIndex) {
          return blocked('practice-waiting-for-visible-change');
        }
        pending = null;
      }
      const control = controlNames.get(intent?.action);
      const discard = intent?.action === 'discard' && typeof intent.tile === 'string';
      const reason = !enabled ? 'practice-auto-disabled'
        : !frame?.geometry.foreground ? 'practice-target-not-foreground'
        : !screen ? 'practice-screen-unconfirmed'
        : !control && !discard ? 'practice-no-eligible-action'
        : !actionableBounds(intent.bounds, frame) ? 'practice-invalid-target-bounds'
        : !Number.isFinite(intent.deadlineAtMs) || now() >= intent.deadlineAtMs ? 'practice-deadline-passed'
        : null;
      if (reason) {
        candidate = null;
        return blocked(reason);
      }
      const signature = JSON.stringify([frame.geometry.version, screen, intent.action, intent.tile ?? null,
        intent.turnId, intent.bounds, intent.guardRegions ?? null]);
      if (candidate?.signature !== signature) {
        candidate = { signature, frameIndex: frame.frameIndex, deadlineAtMs: intent.deadlineAtMs };
        return null;
      }
      if (frame.frameIndex <= candidate.frameIndex) return null;
      const deadlineAtMs = Math.min(candidate.deadlineAtMs, intent.deadlineAtMs);
      if (now() >= deadlineAtMs) return blocked('practice-deadline-passed');
      const stepId = `${intent.roundId}/step-${++step}`;
      const payload = { runId: intent.runId, matchId: intent.matchId, roundId: intent.roundId, turnId: intent.turnId,
        stepId, bounds: intent.bounds, deadlineAtMs, ...(intent.guardRegions && { guardRegions: intent.guardRegions }) };
      const epoch = version;
      inProgress = true;
      candidate = null;
      try {
        await onIntent?.({ frame, screen, action: intent.action, stepId, bounds: intent.bounds });
        if (!enabled || version !== epoch) return blocked('practice-cancelled');
        const action = control ? await source.clickControl(frame, { ...payload, control })
          : await source.click(frame, { ...payload, tile: intent.tile, clickMode: 'window' });
        if (action.performed || action.inputStatus === 'unconfirmed') {
          pending = { screen, frameIndex: frame.frameIndex, geometry: frame.geometry.version,
            uncertain: action.inputStatus === 'unconfirmed' };
        }
        return action;
      } finally {
        inProgress = false;
      }
    },
  };
}
