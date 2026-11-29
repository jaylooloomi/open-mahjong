export async function recordRoundDiscardTiming(page, labels, frameTimes, originalOffsetFrame) {
  const windows = labels.map(({ hand, ...label }) => ({
    ...label, tiles: hand.split(' '), startMs: frameTimes[label.startFrame], endMs: frameTimes[label.endFrame],
    unpromptedEndMs: frameTimes[label.unpromptedEndFrame] ?? null,
    advisoryStartMs: frameTimes[label.advisoryStartFrame] ?? null,
    originalStartFrame: originalOffsetFrame + label.startFrame, originalEndFrame: originalOffsetFrame + label.endFrame,
  }));
  await page.evaluate(windows => {
    const video = document.querySelector('#phase2-video');
    const marks = windows.map(span => ({ ...span, first: null, last: null, attempts: 0, complete: [] }));

    function presented(_now, frame) {
      const mark = { mediaTimeMs: frame.mediaTime * 1000, atMs: window.phaseTwo.now() };
      for (const span of marks) {
        if (mark.mediaTimeMs + 0.01 >= span.startMs) span.first ??= mark;
        if (mark.mediaTimeMs + 0.01 >= span.endMs) span.last ??= mark;
      }
      video.requestVideoFrameCallback(presented);
    }

    document.addEventListener('phase2-advice-displayed', ({ detail: decision }) => {
      const span = marks.find(({ startFrame, endFrame }) =>
        decision.sourceFrameIndex >= startFrame && decision.sourceFrameIndex < endFrame);
      if (!span) return;
      if (span.unpromptedEndFrame !== undefined && decision.sourceFrameIndex >= span.unpromptedEndFrame &&
          decision.sourceFrameIndex < span.advisoryStartFrame) return;
      span.attempts++;
      const rows = [...document.querySelectorAll('#phase2-candidates tr[data-slot-id]')];
      const marker = document.querySelector('#phase2-markers [data-recommended]');
      if (!decision.recommendedSlotId || marker?.dataset.slotId !== decision.recommendedSlotId ||
          rows.length !== span.tiles.length || decision.candidates.length !== span.tiles.length ||
          decision.candidates.some((candidate, index) => candidate.tile !== span.tiles[index] ||
            candidate.legal !== 'valid' || candidate.slotId !== rows[index].dataset.slotId)) return;
      const { inputTable } = window.phaseTwo.evidence().session.history.at(-1);
      const advisoryOnly = Boolean(span.advisoryOnly || decision.sourceFrameIndex >= span.advisoryStartFrame);
      if (inputTable.source.frameIndex !== decision.sourceFrameIndex || Boolean(inputTable.turn.advisoryOnly) !== advisoryOnly ||
          advisoryOnly && (rows.some(row => !row.querySelector('button')?.disabled) || !marker.disabled)) return;
      span.complete.push({
        atMs: window.phaseTwo.now(), renderedAtMediaMs: video.currentTime * 1000,
        source: inputTable.source, slots: rows.length, deadlineAtMs: inputTable.turn.deadlineAtMs,
        recommendation: decision.candidates.find(candidate => candidate.slotId === decision.recommendedSlotId)?.tile, advisoryOnly,
      });
    });
    window.phaseTwoRoundTiming = marks;
    video.requestVideoFrameCallback(presented);
  }, windows);
}

export function readRoundDiscardTiming(page) {
  return page.evaluate(() => window.phaseTwoRoundTiming.map(({ complete, first, last, ...span }) => {
    const timely = first && last ? complete.filter(advice =>
      advice.atMs >= first.atMs - 2 && advice.atMs - first.atMs <= 5000 &&
      advice.atMs < last.atMs && advice.renderedAtMediaMs < (advice.advisoryOnly ? span.endMs : span.unpromptedEndMs ?? span.endMs) &&
      (advice.deadlineAtMs === null || advice.atMs < advice.deadlineAtMs)) : [];
    const accepted = timely[0];
    const offeredInTray = timely.find(advice => advice.advisoryOnly);
    return {
      ...span, first, last, complete: complete.length, advice: accepted ?? null,
      advisoryAdvice: offeredInTray ?? null,
      latencyMs: accepted ? Math.max(0, accepted.atMs - first.atMs) : null,
      visibleWindowMs: span.endMs - span.startMs,
      unpromptedWindowMs: span.unpromptedEndMs === null ? null : span.unpromptedEndMs - span.startMs,
    };
  }));
}
