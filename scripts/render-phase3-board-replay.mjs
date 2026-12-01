import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { isCliEntry } from '../src/shared/cli-entry.mjs';
import { mediaToolPath } from '../src/shared/media.mjs';

const runFile = promisify(execFile);
const require = createRequire(import.meta.url);
const defaultRenderer = fileURLToPath(new URL('../web/phase3/', import.meta.url));
const origin = 'http://open-mahjong-board-export.invalid';
const framePath = /^frames\/\d{6,}\.ppm$/u;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const gapText = '擷取有缺口，等待下一張有效畫面';
const pendingText = '等待此影格的顯示資料';
const analysisViews = new Set(['table', 'claim', 'variants', 'win-choice']);

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function readJournal(text, label) {
  return text.split(/\r?\n/u).flatMap((line, index) => {
    if (!line.trim()) return [];
    try {
      return [JSON.parse(line)];
    } catch (error) {
      throw new Error(`${label} 第 ${index + 1} 列不是有效 JSON。`, { cause: error });
    }
  });
}

function captureTimeline(rows) {
  const captured = rows.filter(row => row?.type === 'frame');
  check(captured.length > 0, '原始日誌沒有擷取影格。');
  const t0 = captured[0].frame?.observedAtMs;
  let previousIndex = -1;
  let previousTime = -1;
  return captured.map(({ frame, view, events }) => {
    check(Number.isSafeInteger(frame?.index) && frame.index > previousIndex &&
      Number.isFinite(frame.observedAtMs) && frame.observedAtMs >= 0 && frame.observedAtMs > previousTime &&
      typeof frame.image === 'string' && framePath.test(frame.image) &&
      /^[a-f0-9]{64}$/u.test(frame.sha256) && Number.isFinite(Date.parse(frame.observedAt)),
    '原始影格的序號、時間、路徑或 SHA-256 不符合擷取格式。');
    previousIndex = frame.index;
    previousTime = frame.observedAtMs;
    return { frame, view, events, time: frame.observedAtMs - t0 };
  });
}

function displayTimeline(rows, captures) {
  const indexed = new Map(captures.map(row => [row.frame.index, row]));
  const display = [];
  let previousTime = -1;
  let sourceOffset;
  for (const [recordIndex, row] of rows.entries()) {
    if (row?.type !== 'display') continue;
    const model = row.model;
    const time = model?.sourceTimeMs;
    check(Number.isFinite(time) && time >= 0 && time >= previousTime &&
      Number.isFinite(Date.parse(model.availableAt)) &&
      (model.events == null || Array.isArray(model.events) &&
        model.events.every(event => !Number.isFinite(event?.timeMs) || event.timeMs <= time)),
    `顯示日誌第 ${recordIndex + 1} 筆可用時間缺失或倒退。`);
    previousTime = time;
    const capture = indexed.get(model.frameIndex);
    if (model.frameIndex === null) {
      check(!model.decision && model.frameTimeMs == null,
        `顯示日誌第 ${recordIndex + 1} 筆未附影格卻帶有推薦或影格時間。`);
    } else {
      check(capture && Number.isFinite(model.frameTimeMs) && model.frameTimeMs >= 0 && time >= model.frameTimeMs,
        `顯示日誌第 ${recordIndex + 1} 筆缺少對應的已擷取影格，或早於來源影格出現。`);
      const wallDelay = Date.parse(model.availableAt) - Date.parse(capture.frame.observedAt);
      const offset = model.frameTimeMs - capture.time;
      // The live source clock can start before the first saved capture.
      // Preserve that offset and independently check it at every anchor.
      sourceOffset ??= offset;
      check(Math.abs(offset - sourceOffset) <= 0.01 && wallDelay >= 0 &&
        Math.abs(wallDelay - (time - model.frameTimeMs)) <= 2,
      `顯示日誌第 ${recordIndex + 1} 筆缺少對應的已擷取影格，或早於來源影格出現。`);
    }
    display.push({ model, capture, time, recordIndex });
  }
  check(display.length > 0, '找不到 display 日誌。請用新版 Windows 牌桌工具補錄。');
  check(Number.isFinite(sourceOffset), '顯示日誌沒有可核對來源時間的影格。');
  return {
    sourceOffset, rows: display.map(entry => ({ ...entry, time: entry.time - sourceOffset })),
  };
}

function capturesWithGaps(rows, captures, gapAfterMs) {
  const wallZero = Date.parse(captures[0].frame.observedAt);
  const gaps = [];
  for (const row of rows.filter(entry => entry?.type === 'capture-gap')) {
    const from = Date.parse(row.from);
    const until = Date.parse(row.until);
    check(Number.isFinite(from) && Number.isFinite(until) && until >= from, '擷取缺口的兩個時間無法核對。');
    // A recorded gap begins after the last good frame, which stays in the replay.
    const previous = captures.findLast(capture => Date.parse(capture.frame.observedAt) <= from);
    const next = captures.find(capture => Date.parse(capture.frame.observedAt) >= until);
    const start = previous ? Math.max(previous.time + 1, from - wallZero) : Math.max(0, from - wallZero);
    const end = Date.parse(next?.frame.observedAt) === until ? next.time : Math.max(start, until - wallZero);
    if (start < end) gaps.push({ start, end, kind: 'capture-gap', reasons: row.reasons ?? [] });
  }
  for (let index = 1; index < captures.length; index++) {
    const start = captures[index - 1].time + gapAfterMs;
    const end = captures[index].time;
    if (start < end && !gaps.some(gap => gap.start < end && gap.end > start)) {
      gaps.push({ start, end, kind: 'no-saved-frame', reasons: [] });
    }
  }
  return gaps;
}

export function buildBoardReplayTimeline(frameRows, displayRows, { gapAfterMs = 2000 } = {}) {
  check(Number.isFinite(gapAfterMs) && gapAfterMs > 0, '擷取缺口門檻必須大於零。');
  const captures = captureTimeline(frameRows);
  const { sourceOffset, rows: displays } = displayTimeline(displayRows, captures);
  const gaps = capturesWithGaps(frameRows, captures, gapAfterMs);
  const changes = [
    ...captures.map(capture => ({ time: capture.time, type: 'capture', capture })),
    ...displays.map(display => ({ time: display.time, type: 'display', display })),
    ...gaps.flatMap(gap => [{ time: gap.start, type: 'gap-start', gap }, { time: gap.end, type: 'gap-end', gap }]),
  ].sort((a, b) => a.time - b.time);
  const samples = [];
  const activeGaps = new Set();
  let capture;
  let display;
  let analysisAfter = -Infinity;
  for (let index = 0; index < changes.length;) {
    const time = changes[index].time;
    // All observations with exactly the same timestamp share a presentation
    // point. Their relative append order is preserved within each journal.
    while (changes[index]?.time === time) {
      const change = changes[index++];
      if (change.type === 'capture') {
        capture = change.capture;
        if (!analysisViews.has(capture.view?.family)) analysisAfter = time;
      }
      if (change.type === 'display') display = change.display;
      if (change.type === 'gap-start') {
        activeGaps.add(change.gap);
        analysisAfter = time;
      }
      if (change.type === 'gap-end') activeGaps.delete(change.gap);
    }
    if (time < 0) continue;
    const gap = [...activeGaps].find(entry => entry.kind === 'capture-gap') ?? activeGaps.values().next().value;
    const hasCurrentModel = Boolean(display?.capture === capture && capture);
    const unavailable = display?.model.frameIndex === null && display.time >= (capture?.time ?? -1);
    const status = gap?.kind ?? (unavailable ? 'display-status' :
      hasCurrentModel ? 'display' : 'display-pending');
    // Ceiling ensures a submillisecond display transition never appears
    // earlier. A same-millisecond collision receives the next available tick
    // so distinct original images are retained.
    const videoPtsMs = Math.max(Math.ceil(time), (samples.at(-1)?.videoPtsMs ?? -1) + 1);
    const model = display?.model;
    // The latest published public analysis remains readable while a new
    // screenshot waits for its own decision. Never hold a previous turn's
    // tile recommendation or carry analysis through a capture interruption.
    const holdAnalysis = status === 'display-pending' && model?.status === 'table' &&
      display.capture && display.capture.time >= analysisAfter && analysisViews.has(capture?.view?.family) &&
      display.capture.frame.source?.version === capture.frame.source?.version;
    samples.push({
      time, videoPtsMs, originalCapture: capture, capture: gap?.kind === 'capture-gap' || unavailable ? null : capture,
      model: status === 'display' || !model ? model ?? null : {
        mode: model.mode, autoEnabled: model.autoEnabled, status: model.status,
        events: model.events, availableAt: model.availableAt,
        ...(holdAnalysis && { seats: model.seats, publicView: model.publicView }),
      },
      recordIndex: display?.recordIndex ?? null, status,
    });
  }
  return { samples, captures, displays, gaps, sourceOffset };
}

export function requireCompletedWindowsReplay(frameRows, summary, timeline) {
  const writer = summary?.source;
  const last = frameRows.at(-1);
  const settlements = new Map();
  for (const capture of timeline.captures) {
    if (capture.view?.family !== 'settlement' || !Array.isArray(capture.events)) continue;
    for (const event of capture.events) {
      if (event.type === 'settlement' && typeof event.roundId === 'string' &&
          ['win', 'draw'].includes(event.settlement?.outcome) && !settlements.has(event.roundId)) {
        settlements.set(event.roundId, { capture, event });
      }
    }
  }
  check(['windows-physical-practice', 'windows-physical-practice-observation'].includes(writer) &&
    summary.failure === null && Number.isSafeInteger(summary.completedRounds) &&
    summary.completedRounds > 0 && summary.snapshots === timeline.captures.length &&
    frameRows.some(row => row.type === 'native.start' && row.source === writer) &&
    last?.type === 'native.end' && last.failure === null &&
    settlements.size === summary.completedRounds &&
    timeline.captures.at(-1).view?.family === 'settlement',
  '請提供已完整打到結算的 Windows 實測目錄與結算紀錄。');
  return [...settlements.values()];
}

function loadRenderPackage(name, override) {
  const bundled = join(process.env.USERPROFILE ?? process.env.HOME ?? '', '.cache', 'codex-runtimes',
    'codex-primary-runtime', 'dependencies', 'node', 'node_modules', name);
  return require(override ?? (existsSync(bundled) ? bundled : name));
}

function normalizeBoard(board, width, height) {
  if (!Array.isArray(board) || board.length !== 4 || !board.every(Number.isSafeInteger)) return null;
  const [x, y, w, h] = board;
  return x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= width && y + h <= height ? board : null;
}

async function readCaptureImage(runDirectory, capture, PNG) {
  const file = await realpath(join(runDirectory, capture.frame.image));
  const contained = relative(runDirectory, file);
  check(!isAbsolute(contained) && !contained.startsWith('..' + sep) &&
    /^frames[\\/]\d{6,}\.ppm$/u.test(contained), '擷取影格指向執行資料夾外。');
  const ppm = await readFile(file);
  check(sha256(ppm) === capture.frame.sha256, `影格 ${capture.frame.index} 的 SHA-256 與擷取日誌不符。`);
  const header = /^P6\n([1-9]\d{0,4}) ([1-9]\d{0,4})\n255\n/u.exec(ppm.subarray(0, 60).toString('ascii'));
  check(header, '原始擷取影格不是 Windows P6 PPM 格式。');
  const [width, height] = header.slice(1).map(Number);
  const rgb = ppm.subarray(header[0].length);
  check(width * height <= 32_000_000 && rgb.length === width * height * 3, '原始影格尺寸不符。');
  const image = new PNG({ width, height });
  for (let source = 0, dest = 0; source < rgb.length; source += 3, dest += 4) {
    image.data[dest] = rgb[source];
    image.data[dest + 1] = rgb[source + 1];
    image.data[dest + 2] = rgb[source + 2];
    image.data[dest + 3] = 255;
  }
  return {
    width, height, board: normalizeBoard(capture.frame.board, width, height),
    url: 'data:image/png;base64,' + PNG.sync.write(image).toString('base64'),
  };
}

function modelToRender(sample, image) {
  if (sample.status === 'display') {
    const { model } = sample;
    const placement = image && normalizeBoard(model.board, image.width, image.height);
    check(image && model.width === image.width && model.height === image.height &&
      (model.board == null && image.board == null || placement && placement.join() === image.board?.join()),
    `影格 ${sample.capture.frame.index} 的顯示位置與原始擷取幾何不符。`);
    return model;
  }
  return {
    mode: sample.model?.mode ?? 'attached', autoEnabled: sample.model?.autoEnabled === true,
    status: sample.status === 'display-status' ? sample.model.status : pendingText,
    sourceTimeMs: sample.time, frameIndex: sample.capture?.frame.index ?? null,
    board: image?.board ?? null, width: image?.width ?? null, height: image?.height ?? null,
    seats: sample.model?.seats ?? [], publicView: sample.model?.publicView ?? null,
    decision: null, events: sample.model?.events ?? [], action: null,
  };
}

const playbackDocument = `<!doctype html>
<html lang="zh-TW"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/board-display.css">
<style>
  html, body { margin: 0; background: #101915; color: #f6edd9; }
  #replay-source { box-sizing: border-box; min-height: 36px; margin: 0; padding: .5rem 1rem;
    font: 600 16px/1.25 system-ui, sans-serif; border-bottom: 1px solid #53665a; color: #efe4ca; }
  .replay-portrait #board-display { padding: 11px 14px; line-height: 1.3; }
  .replay-portrait .display-header { margin-bottom: 8px; }
  .replay-portrait .display-header h1 { font-size: 25px; }
  .replay-portrait .display-status { margin-bottom: 8px; padding: 6px 9px; }
  .replay-portrait .display-layout {
    grid-template-columns: minmax(0, 2.18fr) minmax(0, 1fr);
    gap: 8px;
  }
  .replay-portrait .display-board-column, .replay-portrait .display-side { display: contents; }
  .replay-portrait .display-panel { padding: 8px 9px; }
  .replay-portrait .display-panel .display-heading { margin-bottom: 5px; }
  .replay-portrait .display-decision {
    grid-area: 1 / 1 / 2 / 3;
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    column-gap: 12px;
    block-size: 116px;
  }
  .replay-portrait .display-decision .display-heading, .replay-portrait .display-decision .display-pills { grid-column: 1 / -1; }
  .replay-portrait .display-hero { margin: 0 0 4px; }
  .replay-portrait .display-tile { width: 34px; height: 40px; font-size: 13px; }
  .replay-portrait .display-choice { font-size: 19px; }
  .replay-portrait .display-reason { align-self: center; padding-block: 0 4px;
    display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
  .replay-portrait .display-preview { grid-area: 2 / 1 / 3 / 2; }
  .replay-portrait .display-our-waits { grid-area: 3 / 1 / 4 / 2; }
  .replay-portrait .display-analysis { grid-area: 2 / 2 / 4 / 3; }
  .replay-portrait .display-analysis .display-heading { gap: 5px; }
  .replay-portrait .display-seats { grid-template-columns: minmax(0, 1fr); gap: 5px; }
  .replay-portrait .display-seat { padding: 4px 6px; }
  .replay-portrait .display-seat h3 { display: inline; }
  .replay-portrait .display-seat > small { display: none; }
  .replay-portrait .display-seat .replay-seat-summary { display: inline; margin-left: 4px; }
  .replay-portrait .display-seat .replay-seat-public { display: block; font-size: 11px; }
  .replay-portrait .display-seat .display-waits { margin-top: 1px; }
  .replay-portrait .display-seat .display-waits li:nth-child(n+3) { display: none; }
  .replay-portrait .display-comparison { grid-area: 4 / 1 / 5 / 3; }
  .replay-portrait .display-comparison > .display-table-wrap { display: none; }
  .replay-candidates { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin-top: 4px; }
  .replay-candidate-labels, .replay-candidate-values { display: grid; gap: 3px;
    grid-template-columns: minmax(45px, 1.25fr) minmax(24px, .55fr) minmax(24px, .65fr)
      minmax(39px, 1fr) minmax(65px, 1.5fr); align-items: baseline; text-align: center; }
  .replay-candidate-labels { padding: 3px 4px; color: var(--muted); font-size: 12px; }
  .replay-candidate-row { border-top: 1px solid var(--line); padding: 3px 4px; }
  .replay-candidate-row[data-recommended="true"] { background: var(--selected); color: var(--accent); }
  .replay-candidate-values { font-size: 13px; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
  .replay-candidate-values span:first-child { font-weight: 700; }
  .replay-candidate-reason { margin-top: 1px; font-size: 12px; color: var(--muted);
    overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .replay-candidate-empty { grid-column: 1 / -1; color: var(--muted); }
  .replay-portrait .display-stream { position: fixed; inset: auto 14px 14px; block-size: 190px; }
  .replay-portrait .display-events { max-height: none; overflow: visible; padding-right: 0; }
  .replay-portrait .display-events li { block-size: 38px; padding-block: 3px; }
  .replay-portrait .display-events li:nth-child(n+5) { display: none; }
  .replay-portrait .display-events li :is(strong, small) { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
</style>
<p id="replay-source"></p>
<main id="board-display"></main>
<script type="module">
  import { mountBoardDisplay } from '/board-display.mjs';
  const root = document.querySelector('#board-display');
  const display = mountBoardDisplay(root, { readOnly: true });
  const compact = matchMedia('(min-width: 560px) and (max-width: 760px) and (min-height: 1200px)').matches;
  document.documentElement.classList.toggle('replay-portrait', compact);
  const comparison = root.querySelector('.display-comparison');
  const seatCards = () => [...root.querySelectorAll('.display-seat')];
  let candidateGrid;
  if (compact) {
    candidateGrid = document.createElement('div');
    candidateGrid.className = 'replay-candidates';
    comparison.append(candidateGrid);
  }
  const element = (tag, text, name) => {
    const node = document.createElement(tag);
    node.textContent = text ?? '';
    if (name) node.className = name;
    return node;
  };
  function compactCandidates(model) {
    const raw = [...comparison.querySelectorAll('tbody tr[data-slot-id]')];
    const candidates = new Map((model.decision?.candidates ?? []).map(candidate => [String(candidate.slotId), candidate]));
    const labels = [...comparison.querySelectorAll('thead th')].slice(0, 5).map(cell => cell.textContent);
    const halfway = Math.ceil(raw.length / 2);
    const columns = [raw.slice(0, halfway), raw.slice(halfway)].filter(rows => rows.length).map(rows => {
      const column = element('div');
      const heading = element('div', '', 'replay-candidate-labels');
      heading.append(...labels.map(label => element('span', label)));
      column.append(heading);
      for (const original of rows) {
        const row = element('div', '', 'replay-candidate-row');
        row.dataset.slotId = original.dataset.slotId;
        row.dataset.recommended = original.dataset.recommended;
        const values = element('div', '', 'replay-candidate-values');
        values.append(...[...original.cells].slice(0, 5).map(cell => element('span', cell.textContent.trim())));
        const reason = candidates.get(row.dataset.slotId)?.reasons?.find(text => typeof text === 'string' && text.trim());
        row.append(values, element('div', reason || original.cells[5]?.textContent, 'replay-candidate-reason'));
        column.append(row);
      }
      return column;
    });
    candidateGrid.replaceChildren(...(columns.length ? columns : [
      element('div', comparison.querySelector('tbody td')?.textContent ?? '候選牌位未知', 'replay-candidate-empty'),
    ]));
  }
  function compactSeats(model) {
    const names = new Map([['我', 'bottom'], ['左家', 'left'], ['對家', 'top'], ['右家', 'right']]);
    const byPosition = new Map((Array.isArray(model.seats) ? model.seats : []).map(seat => [seat.position, seat]));
    for (const card of seatCards()) {
      const summary = card.querySelector('small');
      const groups = card.querySelectorAll('.display-waits li').length;
      const count = groups ? '候選 ' + groups + ' 組' : summary?.textContent;
      card.querySelector('h3').after(element('small', count, 'replay-seat-summary'));
      const seat = byPosition.get(names.get(card.querySelector('h3').textContent));
      if (!card.classList.contains('display-public')) {
        const parts = [Array.isArray(seat?.melds) ? '副露 ' + seat.melds.length : '副露未知',
          Number.isSafeInteger(seat?.discardCount) ? '捨牌 ' + seat.discardCount : '捨牌未知'];
        summary.after(element('small', parts.join(' · '), 'replay-seat-public'));
      }
    }
  }
  function inView(node) {
    const rect = node.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.top >= 0 &&
      rect.right <= innerWidth + 0.5 && rect.bottom <= innerHeight + 0.5;
  }
  window.renderRecordedState = async ({ model, imageUrl, sourceLabel }) => {
    document.querySelector('#replay-source').textContent = sourceLabel;
    display.render(model, imageUrl);
    if (compact) {
      compactCandidates(model);
      compactSeats(model);
    }
    const image = root.querySelector('[data-board-image]');
    if (imageUrl) {
      if (!image || image.getAttribute('src') !== imageUrl) throw new Error('原始影格未顯示在回放中。');
      await image.decode();
    }
    await document.fonts.ready;
    if (!compact) return null;
    const rows = [...candidateGrid.querySelectorAll('.replay-candidate-row')];
    const stream = (model.events ?? []).filter(Boolean).slice().sort((a, b) =>
      (Number.isFinite(b.timeMs) ? b.timeMs : -1) - (Number.isFinite(a.timeMs) ? a.timeMs : -1));
    const preview = root.querySelector('.display-preview');
    const analysis = root.querySelector('.display-analysis');
    const events = root.querySelector('.display-stream');
    const eventIds = [...root.querySelectorAll('.display-events li[data-event-id]')]
      .filter(inView).map(item => item.dataset.eventId);
    return {
      candidateSlots: rows.filter(inView).map(row => row.dataset.slotId),
      expectedSlots: model.decision?.candidates?.map(candidate => String(candidate.slotId)) ?? [],
      seatCards: seatCards().filter(inView).map(card => card.querySelector('h3').textContent),
      eventIds, expectedEvents: stream.slice(0, 4).map(event => String(event.id)),
      ownWaitsVisible: inView(root.querySelector('.display-our-waits')),
      boardVisible: inView(preview), boardWidth: preview.getBoundingClientRect().width,
      eventTop: events.getBoundingClientRect().top, analysisTop: analysis.getBoundingClientRect().top,
      comparisonBottom: comparison.getBoundingClientRect().bottom, eventsVisible: inView(events),
    };
  };
</script>`;

function noteFor(sample) {
  const ms = sample.videoPtsMs;
  const minutes = String(Math.floor(ms / 60_000)).padStart(2, '0');
  const seconds = String(Math.floor(ms / 1000) % 60).padStart(2, '0');
  const parts = [`${minutes}:${seconds}.${String(ms % 1000).padStart(3, '0')}`];
  if (sample.capture) parts.push(`原始影格 ${sample.capture.frame.index}`);
  if (sample.status === 'capture-gap') parts.push(gapText);
  if (sample.status === 'no-saved-frame') parts.push('缺少新影格，保留上一張原始畫面');
  if (sample.status === 'display-pending') parts.push(pendingText);
  return parts.join(' · ');
}

export function verifyReplayPortrait(layout, frameIndex, firstLayout) {
  const { candidateSlots, expectedSlots, seatCards, eventIds, expectedEvents, ownWaitsVisible, boardVisible, boardWidth } = layout;
  const { eventTop, analysisTop, comparisonBottom, eventsVisible } = layout;
  const seatLabels = ['左家', '對家', '右家', '我', '別人怎麼讀我'];
  check(candidateSlots.length === expectedSlots.length && new Set(candidateSlots).size === candidateSlots.length &&
    expectedSlots.every(slot => candidateSlots.includes(slot)) &&
    seatCards.length === seatLabels.length && seatLabels.every(label => seatCards.includes(label)) &&
    eventIds.length === expectedEvents.length && eventIds.every((id, index) => id === expectedEvents[index]) &&
    ownWaitsVisible && boardVisible && eventsVisible &&
    [eventTop, analysisTop, comparisonBottom].every(Number.isFinite) && comparisonBottom <= eventTop + 0.5,
  `回放畫面裁切了候選牌、四家資料、聽張或最新事件（影格 ${frameIndex ?? '未知'}）。`);
  check(!firstLayout || Math.abs(firstLayout.eventTop - eventTop) <= 0.5 &&
    Math.abs(firstLayout.analysisTop - analysisTop) <= 0.5,
  `回放事件流或四家分析位置移動（影格 ${frameIndex ?? '未知'}）。`);
  return { candidateSlots, seatCards, eventIds, ownWaitsVisible, boardWidth, eventTop, analysisTop };
}

export async function renderReplayImages({ timeline, runDirectory, screenDirectory, renderer, width, height }) {
  const { chromium } = loadRenderPackage('playwright', process.env.OPEN_MAHJONG_PLAYWRIGHT);
  const { PNG } = loadRenderPackage('pngjs', process.env.OPEN_MAHJONG_PNGJS);
  const installedChrome = join(process.env.ProgramFiles ?? 'C:/Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe');
  const executablePath = process.env.OPEN_MAHJONG_BROWSER ??
    (process.platform === 'win32' && existsSync(installedChrome) ? installedChrome : undefined);
  const assets = new Map([
    ['/', { body: playbackDocument, contentType: 'text/html; charset=utf-8' }],
    ['/board-display.css', { body: await readFile(join(renderer, 'board-display.css')), contentType: 'text/css' }],
    ['/board-display.mjs', { body: await readFile(join(renderer, 'board-display.mjs')), contentType: 'text/javascript' }],
  ]);
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      const asset = url.origin === origin && assets.get(url.pathname);
      if (asset) await route.fulfill(asset);
      else await route.abort();
    });
    await page.goto(origin);
    await page.waitForFunction(() => typeof window.renderRecordedState === 'function');
    let previous;
    let image;
    let firstLayout;
    const screenshots = [];
    for (const sample of timeline.samples) {
      if (sample.originalCapture !== previous) {
        previous = sample.originalCapture;
        image = previous ? await readCaptureImage(runDirectory, previous, PNG) : null;
      }
      const visibleImage = sample.capture ? image : null;
      const model = modelToRender(sample, visibleImage);
      const layout = await page.evaluate(properties => window.renderRecordedState(properties), {
        model, imageUrl: visibleImage?.url ?? '', sourceLabel: noteFor(sample),
      });
      if (layout) {
        sample.portrait = verifyReplayPortrait(layout, sample.capture?.frame.index, firstLayout);
        firstLayout ??= sample.portrait;
      }
      const filename = `state-${String(screenshots.length).padStart(6, '0')}.png`;
      await page.screenshot({ path: join(screenDirectory, filename), animations: 'disabled', caret: 'hide' });
      screenshots.push(filename);
    }
    return screenshots;
  } finally {
    await browser.close();
  }
}

export function buildReplayConcat(samples, screenshots, finalHoldMs = 1500) {
  check(Number.isSafeInteger(finalHoldMs) && finalHoldMs > 0, '片尾停留時間必須為正整數毫秒。');
  check(samples.length > 0 && samples.length === screenshots.length, '回放時間和螢幕畫面數量不符。');
  const rows = ['ffconcat version 1.0'];
  for (const [index, sample] of samples.entries()) {
    const filename = screenshots[index];
    check(/^state-\d{6,}\.png$/u.test(filename), '回放圖片路徑不符合預期。');
    const duration = index === samples.length - 1 ? finalHoldMs : samples[index + 1].videoPtsMs - sample.videoPtsMs;
    check(Number.isSafeInteger(duration) && duration > 0, '回放時間未嚴格遞增。');
    rows.push(`file 'composited/${filename}'`, 'option framerate 1000', 'duration ' + (duration / 1000).toFixed(3));
  }
  rows.push(`file 'composited/${screenshots.at(-1)}'`, 'option framerate 1000');
  return rows.join('\n') + '\n';
}

function hasFastStart(buffer) {
  let seenMovie = false;
  for (let offset = 0; offset + 8 <= buffer.length;) {
    const size32 = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    if (type === 'mdat') return seenMovie;
    if (type === 'moov') seenMovie = true;
    if (size32 === 1 && offset + 16 > buffer.length) return false;
    const size = size32 === 1 ? Number(buffer.readBigUInt64BE(offset + 8)) : size32;
    if (size < (size32 === 1 ? 16 : 8) || offset + size > buffer.length) return false;
    offset += size;
  }
  return false;
}

export function verifyReplayMedia(probe, samples, { width, height, finalHoldMs }) {
  const stream = probe.streams?.[0];
  check(probe.streams?.length === 1 && stream?.codec_type === 'video' && stream.codec_name === 'h264' &&
    stream.pix_fmt === 'yuv420p' && stream.width === width && stream.height === height &&
    stream.time_base === '1/1000' && stream.has_b_frames === 0, '回放影片的編碼、畫質或時間基準不符。');
  const expected = samples.map(sample => sample.videoPtsMs);
  expected.push(expected.at(-1) + finalHoldMs);
  const decoded = probe.frames?.map(frame => Number(frame.best_effort_timestamp)) ?? [];
  const durationMs = Number(probe.format?.duration) * 1000;
  check(decoded.length === expected.length && Number(stream.nb_read_frames) === decoded.length &&
    decoded.every((time, index) => time === expected[index] && (index === 0 || decoded[index - 1] < time)) &&
    durationMs > decoded.at(-1), '解碼影格的時間或數量與回放計畫不符。');
  return {
    durationMs, decodedFrames: decoded.length, width, height, codec: stream.codec_name, pixelFormat: stream.pix_fmt,
    mediaTimeBase: stream.time_base, finalHoldMs,
    maximumPresentationDelayMs: Math.max(...samples.map(sample => sample.videoPtsMs - sample.time)),
  };
}

async function encodeReplay(output, timeline, width, height, finalHoldMs) {
  const video = join(output, 'phase3-board-replay.mp4');
  const options = { windowsHide: true, cwd: output };
  await runFile(mediaToolPath('ffmpeg'), [
    '-nostdin', '-hide_banner', '-loglevel', 'error', '-xerror', '-n', '-threads', '1', '-filter_threads', '1',
    '-f', 'concat', '-safe', '0', '-i', 'timeline.ffconcat', '-map', '0:v:0', '-an', '-sn', '-dn',
    '-fps_mode', 'passthrough', '-enc_time_base', '1:1000', '-c:v', 'libx264', '-threads:v', '1',
    '-preset', 'veryfast', '-crf', '19', '-pix_fmt', 'yuv420p', '-bf', '0', '-level:v', '4.1',
    '-bsf:v', 'h264_metadata=tick_rate=60/1:fixed_frame_rate_flag=0',
    '-video_track_timescale', '1000', '-movflags', '+faststart', video,
  ], options);
  const probe = await runFile(mediaToolPath('ffprobe'), [
    '-v', 'error', '-threads', '1', '-count_frames', '-show_streams', '-show_frames', '-show_format',
    '-show_entries', 'frame=best_effort_timestamp:stream=codec_type,codec_name,pix_fmt,width,height,time_base,nb_read_frames,has_b_frames:format=duration',
    '-of', 'json', video,
  ], { ...options, maxBuffer: 8 * 1024 * 1024 });
  check(!probe.stderr, '回放有無法完整解碼的畫面。');
  const metrics = verifyReplayMedia(JSON.parse(probe.stdout), timeline.samples, { width, height, finalHoldMs });
  const movie = await readFile(video);
  check(hasFastStart(movie), '回放 MP4 未支援前段開始播放。');
  return { ...metrics, hasFastStart: true, bytes: movie.length, sha256: sha256(movie) };
}

export async function renderPhase3BoardReplay({
  run, output, renderer = defaultRenderer, width = 640, height = 1440, finalHoldMs = 1500,
} = {}) {
  check(typeof run === 'string' && typeof output === 'string', '請指定 --run 和新的 --output 目錄。');
  check([width, height].every(size => Number.isSafeInteger(size) && size % 2 === 0) &&
    width >= 384 && width <= 1920 && height >= 720 && height <= 1920 &&
    Math.ceil(width / 16) * Math.ceil(height / 16) <= 8192,
  '請使用偶數輸出尺寸（寬 384–1920、高 720–1920）且符合行動裝置 H.264 4.1。');
  check(Number.isSafeInteger(finalHoldMs) && finalHoldMs > 0 && finalHoldMs <= 15_000,
    '片尾停留時間必須介於 1 和 15000 毫秒。');
  const runDirectory = await realpath(resolve(run));
  const destination = resolve(output);
  const [rawFrames, rawDisplay, summaryBytes] = await Promise.all([
    readFile(join(runDirectory, 'frames.ndjson')),
    readFile(join(runDirectory, 'display.ndjson')).catch(error => {
      if (error.code === 'ENOENT') throw new Error('找不到 display.ndjson，請使用新版 Windows 牌桌工具補錄。', { cause: error });
      throw error;
    }),
    readFile(join(runDirectory, 'summary.json')),
  ]);
  const frameRows = readJournal(rawFrames.toString('utf8'), '擷取日誌');
  const displayRows = readJournal(rawDisplay.toString('utf8'), '顯示日誌');
  const nativeSummary = JSON.parse(summaryBytes);
  const timeline = buildBoardReplayTimeline(frameRows, displayRows);
  const settlements = requireCompletedWindowsReplay(frameRows, nativeSummary, timeline);
  check(timeline.samples.some(sample => sample.status === 'display'), '本次擷取沒有能與原始影格對齊的顯示狀態。');
  await mkdir(dirname(destination), { recursive: true });
  await mkdir(destination);
  const screenDirectory = join(destination, 'composited');
  await mkdir(screenDirectory);
  const screenshots = await renderReplayImages({
    timeline, runDirectory, screenDirectory, renderer: resolve(renderer), width, height,
  });
  await writeFile(join(destination, 'timeline.ffconcat'), buildReplayConcat(timeline.samples, screenshots, finalHoldMs), { flag: 'wx' });
  const media = await encodeReplay(destination, timeline, width, height, finalHoldMs);
  const renderedRecords = new Set(timeline.samples.filter(sample => sample.status === 'display').map(sample => sample.recordIndex));
  const portraits = timeline.samples.flatMap(sample => sample.portrait ? [sample.portrait] : []);
  const report = {
    version: 1, source: 'windows-physical-practice-composited-replay', runDirectory,
    reportBasis: 'Actual saved capture pixels with recorded display models at their logged availability.',
    frameJournalSha256: sha256(rawFrames), displayJournalSha256: sha256(rawDisplay), summarySha256: sha256(summaryBytes),
    media,
    ...(portraits.length && { portrait: {
      checkedFrames: portraits.length, maximumVisibleCandidates: Math.max(...portraits.map(frame => frame.candidateSlots.length)),
      seatCards: portraits[0].seatCards, latestEventsPerFrame: Math.max(...portraits.map(frame => frame.eventIds.length)),
    } }),
    nativeSummary, sourceImages: timeline.captures.length, displayRecords: timeline.displays.length,
    renderedDisplayRecords: renderedRecords.size, displayClockOffsetMs: timeline.sourceOffset,
    sourceGapCount: timeline.gaps.length, gaps: timeline.gaps,
    settlements: settlements.map(({ capture, event }) => ({
      frameIndex: capture.frame.index, captureRelativeMs: capture.time,
      videoPtsMs: timeline.samples.find(sample => sample.capture === capture)?.videoPtsMs ?? null,
      roundId: event.roundId, outcome: event.settlement.outcome,
    })),
    samples: timeline.samples.map((sample, index) => ({
      videoPtsMs: sample.videoPtsMs, sourceTimeMs: sample.time, capture: sample.capture?.frame.index ?? null,
      sourceImage: sample.capture?.frame.image ?? null, sourceSha256: sample.capture?.frame.sha256 ?? null,
      renderedImage: 'composited/' + screenshots[index],
      ...(sample.portrait && { portrait: sample.portrait }),
      displayRecord: sample.recordIndex === null ? null : sample.recordIndex + 1,
      displayAvailableAt: sample.model?.availableAt ?? null, status: sample.status,
      ...(sample.originalCapture && !sample.capture && { maskedCapture: sample.originalCapture.frame.index }),
      latestVisibleEventId: sample.model?.events?.[0]?.id ?? null,
      ...(sample.status === 'display' && {
        roundId: sample.model.roundId ?? null, turnId: sample.model.turnId ?? null,
        overlayConfirmation: sample.model.overlay?.confirmedAtMs ?? null,
        recommendedSlotId: sample.model.decision?.recommendedSlotId ?? null,
        action: sample.model.action ? { id: sample.model.action.id ?? null, status: sample.model.action.status ?? null } : null,
      }),
    })),
  };
  await writeFile(join(destination, 'verification.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  return report;
}

if (isCliEntry(import.meta.url)) {
  const { values } = parseArgs({ options: {
    run: { type: 'string' }, output: { type: 'string' }, renderer: { type: 'string' }, width: { type: 'string' },
    height: { type: 'string' }, 'hold-ms': { type: 'string' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log('Usage: node scripts/render-phase3-board-replay.mjs --run <native-run> --output <new-directory> [--width 640 --height 1440] [--hold-ms 1500]');
  } else {
    try {
      const report = await renderPhase3BoardReplay({
        run: values.run, output: values.output, renderer: values.renderer,
        width: Number(values.width ?? 640), height: Number(values.height ?? 1440), finalHoldMs: Number(values['hold-ms'] ?? 1500),
      });
      console.log(JSON.stringify({ output: resolve(values.output), media: report.media, settlements: report.settlements }, null, 2));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
