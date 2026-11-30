const actionFamilies = new Map([
  ['play', ['menu']], ['start', ['start']], ['next-round', ['settlement']],
  ['chi', ['claim']], ['peng', ['claim']], ['kong', ['claim', 'table']],
  ['hu', ['claim', 'win-choice']], ['pass', ['claim', 'win-choice', 'variants']],
  ['ting', ['table']], ['cancel-ting', ['table']],
  ['claim-variant', ['variants']], ['back', ['variants']],
]);
const transportNames = new Map([['play', 'open-table'], ['claim-variant', 'chi-option']]);
const variantLabel = /^(?:[1-9]{3}[萬條筒]|對子|碰|(?:暗槓|補槓) [^\s\p{C}]{1,12})$/u;
const discardFace = /^(?:[1-9][smp]|[ESWNFCP])$/u;
const blockedView = new Set(['unknown', 'obscured']);
const scopeFields = ['runId', 'matchId', 'roundId', 'turnId'];

function requestedStep(value) {
  if (typeof value === 'string' && actionFamilies.has(value)) return Object.freeze({ action: value });
  if (value && Object.keys(value).length === 2 && value.action === 'claim-variant' &&
      typeof value.label === 'string' && variantLabel.test(value.label)) {
    return Object.freeze({ action: value.action, label: value.label });
  }
  if (value && Object.keys(value).length === 2 && value.action === 'discard' &&
      typeof value.tile === 'string' && discardFace.test(value.tile)) {
    return Object.freeze({ action: value.action, tile: value.tile });
  }
  throw new TypeError('Unknown practice exercise control or variant label.');
}

function containsPoint(rectangle, point) {
  return [rectangle?.x, rectangle?.y, rectangle?.width, rectangle?.height].every(Number.isSafeInteger) &&
    rectangle.width > 0 && rectangle.height > 0 &&
    point.x >= rectangle.x && point.x < rectangle.x + rectangle.width &&
    point.y >= rectangle.y && point.y < rectangle.y + rectangle.height;
}

function usableControl(control, view, frame) {
  const point = control?.clickPoint;
  return view.controls.includes(control) && control?.state === 'enabled' &&
    Number.isSafeInteger(point?.x) && Number.isSafeInteger(point?.y) &&
    containsPoint(control.bounds, point) && containsPoint(view.board, point) &&
    containsPoint({ x: 0, y: 0, width: frame.width, height: frame.height }, point);
}

function matchesIntent(plan, step, intent) {
  if (intent?.action !== step.action || !Array.isArray(intent.bounds) || intent.bounds.length !== 4 ||
      !intent.bounds.every(Number.isSafeInteger)) return false;
  const [left, top, width, height] = intent.bounds;
  if (plan.discardTile) return intent.tile === plan.discardTile && left >= 0 && top >= 0 && width > 0 && height > 0;
  const { x, y } = plan.control.clickPoint;
  return left === x && top === y && width === 1 && height === 1;
}

/**
 * A test-only choice policy for the existing pixel reader and action runner.
 * The runner still requires consecutive frames, valid focus and a visible
 * change after dispatch. Independent evidence must verify the actual result.
 */
export function createPracticeControlExercise(sequence) {
  if (!Array.isArray(sequence) || sequence.length < 1 || sequence.length > 16)
    throw new TypeError('A practice exercise requires between one and sixteen requested controls.');
  const steps = Array.from(sequence, requestedStep);
  let completed = 0;
  let uncertain = false;
  let lastDispatchFrame = -1;
  let current;

  return {
    select(view, frame, fallback) {
      const step = steps[completed];
      let control = null;
      let discardTile = null;
      let requested = false;
      let allowDiscard = false;
      if (step && !uncertain && frame?.geometry?.foreground === true && view?.board &&
          !blockedView.has(view.family) && Array.isArray(view.controls)) {
        const expectedFamily = actionFamilies.get(step.action)?.includes(view.family);
        const matching = expectedFamily ? view.controls.filter(item => item.action === step.action) : [];
        const holdOpen = expectedFamily && (matching.length > 0 || view.family === 'variants' ||
          view.controls.some(item => item.action === 'unknown'));
        if (step.action === 'discard' && view.family === 'table') {
          discardTile = step.tile;
          requested = true;
        } else if (holdOpen) {
          const usable = matching.filter(item => (step.label === undefined || step.label === item.label) &&
            usableControl(item, view, frame));
          if (usable.length === 1) {
            control = usable[0];
            requested = true;
          }
        } else {
          const candidate = fallback?.(view);
          if (actionFamilies.get(candidate?.action)?.includes(view.family) && usableControl(candidate, view, frame))
            control = candidate;
          allowDiscard = !control && view.family === 'table';
        }
      }
      const plan = Object.freeze({ control, allowDiscard, discardTile });
      current = requested ? { plan, frame, step } : null;
      return plan;
    },
    recordDispatch({ plan, frame, intent, action } = {}) {
      if (!current || current.plan !== plan || current.frame !== frame || !action) return false;
      const { step } = current;
      current = null;
      if (!matchesIntent(plan, step, intent)) return false;
      if (action.inputStatus === 'unconfirmed') {
        uncertain = true;
        return false;
      }
      const transportMatches = plan.discardTile ? action.control === undefined && action.tile === plan.discardTile
        : action.control === (transportNames.get(step.action) ?? step.action);
      if (action.performed !== true || action.inputStatus !== 'sent' || action.clickMode !== 'window' || !transportMatches ||
          !Number.isSafeInteger(action.frameIndex) || action.frameIndex <= lastDispatchFrame ||
          action.frameIndex !== frame.frameIndex || action.geometryVersion !== frame.geometry.version ||
          !scopeFields.every(field => typeof intent[field] === 'string' && intent[field] === action[field])) return false;
      lastDispatchFrame = action.frameIndex;
      completed++;
      return true;
    },
    progress() {
      return { completed, total: steps.length, next: steps[completed] ?? null, complete: completed === steps.length };
    },
  };
}
