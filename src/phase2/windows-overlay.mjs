import { phaseTwoAdviceDeadline, readPhaseTwoDecision } from './phase2-contract.mjs';

const riskLabels = { low: '低', medium: '中', moderate: '中', high: '高', severe: '很高', critical: '很高' };

export function createWindowsPhaseTwoOverlay(source, { now = () => performance.now() } = {}) {
  let disposed = false;
  let generation = 0;

  async function hide() {
    generation++;
    return source.hideOverlay();
  }

  async function prepare() {
    return disposed ? { ready: false, reason: 'overlay-closed' } : await source.prepareOverlay?.() ?? { ready: true };
  }

  return Object.freeze({
    prepare,
    async update({ frame, table, decision } = {}) {
      const epoch = ++generation;
      if (disposed || !frame?.geometry?.foreground || table?.type !== 'table' || !decision ||
          frame.frameIndex !== table.source.frameIndex || frame.geometry.version !== table.geometry?.version) return hide();
      const cutoff = phaseTwoAdviceDeadline(table);
      if (cutoff === null || now() >= cutoff) return hide();
      const ready = await prepare();
      if (!ready.ready) return { visible: false, reason: ready.reason, markers: 0 };
      if (epoch !== generation) return { visible: false, reason: 'overlay-cancelled', markers: 0 };
      if (disposed || now() >= cutoff) return hide();
      readPhaseTwoDecision(decision, table);
      const slots = new Map(table.turn.candidateSlots.map(slot => [slot.id, slot]));
      const marks = decision.candidates.flatMap(candidate => {
        const bounds = slots.get(candidate.slotId)?.bounds;
        if (!bounds || bounds[2] < 6 || bounds[3] < 6) return [];
        const [x, y, width, height] = bounds;
        const risk = candidate.dealInRisk;
        const level = riskLabels[risk?.level] ?? '未知';
        let label = level;
        if (risk?.calibrated === true && Number.isFinite(risk.probability) && risk.probability >= 0 && risk.probability <= 1) {
          const estimate = `估計 ${(100 * risk.probability).toFixed(1)}%`;
          label = level === '未知' ? estimate : `${level} ${estimate}`;
        }
        return [{ x, y, width, height, label, recommended: candidate.slotId === decision.recommendedSlotId }];
      });
      return marks.length ? source.showOverlay(frame, marks, cutoff) : hide();
    },
    hide,
    dispose() {
      disposed = true;
      return hide();
    },
  });
}
