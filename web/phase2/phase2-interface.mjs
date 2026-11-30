import { phaseTwoAdviceDeadline } from '../../src/phase2/phase2-contract.mjs';
import { mountOpponentSeatOverlay, mountOpponentWaitsPanel } from './phase2-opponent-waits-panel.mjs';
import { createPhaseTwoMockController, projectPhaseTwoSlot } from '../../src/phase2/phase2-mock.mjs';

const unknown = '未知';
const honor = { E: '東', S: '南', W: '西', N: '北', C: '中', F: '發', P: '白' };
const suits = { m: '萬', p: '筒', s: '索' };
const riskLabels = { low: '低', medium: '中', moderate: '中', high: '高', severe: '很高', critical: '很高', unknown };
const seats = { bottom: '底家', right: '右家', top: '對家', left: '左家' };
const modeLabels = { offense: '偏進攻', defense: '偏防守' };

function tileLabel(tile) {
  return tile ? honor[tile] ?? (suits[tile[1]] ? tile[0] + suits[tile[1]] : tile) : unknown;
}

function timestamp(number) {
  const seconds = Math.floor(number / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

function percentText(numeric, calibrated) {
  return typeof numeric === 'number' && numeric >= 0 && numeric <= 1 && calibrated === true
    ? (numeric * 100).toFixed(1) + '%' : null;
}

function riskText(risk) {
  const level = riskLabels[risk?.level] ?? riskLabels[risk?.combined?.level] ?? null;
  const estimate = percentText(risk?.probability, risk?.calibrated);
  if (!estimate) return level ?? unknown;
  return (level ? level + ' · ' : '估計 ') + estimate;
}

function offenseText(offense) {
  if (!offense) return unknown;
  const count = offense.ukeire?.count ?? offense.ukeireCount ?? offense.ukeire;
  const fields = [];
  if (Number.isFinite(count)) fields.push(`受入 ${count}`);
  if (Number.isFinite(offense.tatsu?.quality)) fields.push(`搭子 ${offense.tatsu.quality}`);
  if (Number.isFinite(offense.shanten)) fields.push(`${offense.shanten} 向聽`);
  return fields.join(' · ') || unknown;
}

function mountMarkup(root) {
  root.innerHTML = `
    <div class="phase2-shell">
      <header class="phase2-topbar">
        <div><h1>出牌分析</h1><p>神來也麻將 · 影片模擬</p></div>
        <label id="phase2-file-picker" hidden>開啟影片 <input id="phase2-file" type="file" accept="video/*"></label>
      </header>
      <div id="phase2-workbench" class="phase2-workbench">
        <div>
          <div id="phase2-stage" class="phase2-stage">
            <video id="phase2-video" controls playsinline preload="metadata" disablepictureinpicture></video>
            <div id="phase2-opponent-seat-overlay" class="phase2-opponent-seat-overlay" hidden></div>
            <div id="phase2-markers" class="phase2-markers"></div>
          </div>
          <p id="phase2-status" class="phase2-status" role="status">等待影片。</p>
          <p id="phase2-action-status" role="status">尚無模擬點牌。</p>
          <p id="phase2-outcome" role="status">尚無可確認的原片結算。</p>
        </div>
        <aside id="phase2-hud" class="phase2-hud" aria-label="出牌分析浮窗">
          <header class="phase2-hud-header"><h2>即時建議</h2><button id="phase2-drag" type="button" title="拖動浮窗，按下恢復位置">移動浮窗 ↔</button></header>
          <dl class="phase2-readouts">
            <div><dt>原片倒數</dt><dd id="phase2-countdown">未知</dd></div>
            <div><dt>輪到</dt><dd id="phase2-turn">未知</dd></div>
            <div><dt>目前打法</dt><dd id="phase2-strategy">未知</dd></div>
          </dl>
          <div class="phase2-switches">
            <label id="phase2-style-picker" hidden>風格 <select id="phase2-style"></select></label>
            <label>攻守 <select id="phase2-strategy-mode"><option value="offense">偏進攻</option><option value="defense">偏防守</option></select></label>
            <label><input id="phase2-auto" type="checkbox"> 自動模擬點牌</label>
          </div>
          <p id="phase2-strategy-reason" class="phase2-reason">等待策略。</p>
          <p id="phase2-next-strategy" class="phase2-reason" hidden></p>
          <p id="phase2-recommendation" class="phase2-recommendation" aria-live="polite">總推薦　未知</p>
          <div class="phase2-comparison" tabindex="0" aria-label="各候選牌比較">
            <table>
              <thead><tr><th scope="col">出牌</th><th scope="col">進攻</th><th scope="col">放槍</th><th scope="col">下家</th></tr></thead>
              <tbody id="phase2-candidates"><tr><td colspan="4">等待可出牌的畫面。</td></tr></tbody>
            </table>
          </div>
          <p id="phase2-categories" class="phase2-reason" hidden></p>
          <div id="phase2-opponent-waits-host"></div>
          <div class="phase2-history">
            <label>建議回看 <select id="phase2-history"><option value="">目前回合</option></select></label>
            <button id="phase2-locate" type="button" hidden>定位影片</button>
            <p id="phase2-history-status" hidden></p>
          </div>
        </aside>
      </div>
    </div>`;
  return new Map([...root.querySelectorAll('[id]')].map(element => [element.id.replace('phase2-', ''), element]));
}

export function mountPhaseTwoInterface(root, { onFrame = () => {}, onRun = () => {}, onStrategyMode = () => {},
  onStrategyStyle = () => {}, onMockAction = () => {}, onCancel = () => {}, onFile, onAdviceDisplayed = () => {} } = {}) {
  const ui = mountMarkup(root);
  const item = name => ui.get(name);
  const video = item('video');
  const stage = item('stage');
  const opponents = mountOpponentWaitsPanel(item('opponent-waits-host'), { formatTile: tileLabel, formatTime: timestamp });
  const opponentOverlay = item('opponent-seat-overlay');
  const setOpponentOverlay = mountOpponentSeatOverlay(opponentOverlay, { formatTile: tileLabel });
  const document = root.ownerDocument;
  const window = document.defaultView;
  const listeners = new AbortController();
  const listen = (target, type, callback) => target.addEventListener(type, callback, { signal: listeners.signal });
  let clock = window.performance.now();
  const now = () => Math.max(0, window.performance.now() - clock);
  let runId = null;
  let mediaId = null;
  let sourceNumber = 0;
  let geometryNumber = 1;
  let viewport = { width: stage.clientWidth, height: stage.clientHeight };
  let frame = null;
  let frameCallback = null;
  let pendingStart = null;
  let firstActiveFrameAtMs = 0;
  let seeking = false;
  let currentStatus = '等待影片。';
  let strategy = { name: unknown, version: null, mode: 'offense', reason: '等待策略。',
    nextMode: null, nextReason: null, nextWinningStreak: null };
  let outcomes = new Map();
  let recordedHistoryCount = 0;
  let selectedHistory = null;
  let keepHistoryOnSeek = false;
  let expiryTimer = null;
  let displayedCutoff = null;
  let rowKey = null;
  let markerKey = null;

  function node(tag, text) {
    const output = document.createElement(tag);
    if (text !== undefined) output.textContent = text;
    return output;
  }

  const text = (name, value) => {
    const element = item(name);
    if (element.textContent !== value) element.textContent = value;
  };

  const mock = createPhaseTwoMockController({
    now, onChange: render,
    isPlaybackCurrent: () => !video.paused && !video.seeking && video.playbackRate === 1,
    onAction(record) {
      text('action-status', `已模擬點出 ${tileLabel(record.tile)} · ${record.roundId} / ${record.turnId} · ${timestamp(record.source.timeMs)}`);
      item('action-status').dataset.mode = record.mode;
      onMockAction(record);
    },
    onCancel(record) { onCancel(record); },
  });

  function chooseWith(button, slot, available, allowPointer) {
    const binding = available && mock.bindingFor(slot.id);
    button.dataset.slotId = slot.id;
    if (!binding) {
      if (allowPointer) button.setAttribute('aria-disabled', 'true');
      button.disabled = true;
      return;
    }
    button.addEventListener('click', () => mock.selectSlot(slot.id, binding));
  }

  function updateRows(table, advice, manual) {
    const slots = table?.turn.candidateSlots ?? null;
    const key = JSON.stringify([slots, advice, manual, table?.turnId, table?.roundId, table?.geometry?.version, table?.runId]);
    if (key === rowKey) return;
    rowKey = key;
    const body = item('candidates');
    if (!slots?.length) {
      const row = node('tr');
      const cell = node('td', table?.turn.canDiscard === true ? '候選牌目前未知。' : '等待可出牌的畫面。');
      cell.colSpan = 4;
      row.append(cell);
      body.replaceChildren(row);
      return;
    }
    const candidates = advice?.candidates ?? [];
    body.replaceChildren(...slots.map((slot, index) => {
      const candidate = candidates[index];
      const row = node('tr');
      row.dataset.slotId = slot.id;
      if (advice?.recommendedSlotId === slot.id) row.dataset.recommended = '';
      const button = node('button', tileLabel(slot.tile));
      button.type = 'button';
      button.setAttribute('aria-label', `模擬出牌 ${tileLabel(slot.tile)}，第 ${index + 1} 格`);
      chooseWith(button, slot, manual, false);
      const tile = node('td');
      tile.append(button);
      const detail = node('td', riskText(candidate?.dealInRisk));
      const reasons = candidate?.reasons ?? [];
      const opponents = candidate?.dealInRisk?.bySeat ?? [];
      if (reasons.length || Object.keys(opponents).length) {
        const expand = node('details');
        expand.append(node('summary', '依據'));
        for (const reason of reasons) expand.append(node('p', reason));
        for (const [position, entry] of Object.entries(opponents)) {
          const where = entry.position ?? position;
          const tenpai = entry.tenpai;
          const readiness = { ready: '已聽牌', 'not-ready': '未聽牌', declared: '已宣告聽牌' };
          const waitText = tenpai?.waits?.map(tileLabel).join('、');
          const readinessEstimate = percentText(tenpai?.probability, tenpai?.calibrated);
          const waitEstimate = percentText(tenpai?.waitProbability, tenpai?.waitCalibrated);
          let extra = tenpai ? ' · ' + (readiness[tenpai.state] ??
            (readinessEstimate ? '聽牌估計 ' + readinessEstimate : '聽牌未知')) : '';
          if (waitText) extra += ` · 等 ${waitText}`;
          if (waitEstimate) extra += ' · 等此牌估計 ' + waitEstimate;
          expand.append(node('p', `${seats[where] ?? where} ${riskText(entry)}${extra}`));
          for (const reason of entry.evidence ?? []) expand.append(node('p', reason));
        }
        detail.append(expand);
      }
      const impact = candidate?.nextSeatImpact;
      const calls = { chi: '吃', pon: '碰', kong: '槓' };
      const callText = impact?.possibleCalls?.map(call => calls[call] ?? call).join('、');
      const impactLabel = riskText(impact) + (callText ? ` · 可${callText}` : '');
      row.append(tile, node('td', offenseText(candidate?.offense)), detail, node('td', impactLabel));
      return row;
    }));
  }

  function updateMarkers(table, advice, manual) {
    const slots = table?.turn.canDiscard === true ? table.turn.candidateSlots : null;
    const key = JSON.stringify([slots, table?.geometry, table?.runId, table?.roundId, table?.turnId, viewport, manual,
      advice?.recommendedSlotId, advice?.candidates.map(candidate => candidate.dealInRisk)]);
    if (key === markerKey) return;
    markerKey = key;
    const markers = item('markers');
    if (!slots) { markers.replaceChildren(); return; }
    markers.replaceChildren(...slots.flatMap((slot, index) => {
      const position = projectPhaseTwoSlot(slot.bounds, table.geometry, viewport);
      if (!position) return [];
      const button = node('button');
      const risk = riskText(advice?.candidates[index]?.dealInRisk);
      button.type = 'button';
      button.className = 'phase2-marker';
      button.dataset.risk = risk;
      if (advice?.recommendedSlotId === slot.id) button.dataset.recommended = '';
      button.setAttribute('aria-label', `${tileLabel(slot.tile)}，第 ${index + 1} 格，放槍 ${risk}`);
      button.append(node('span', risk));
      Object.assign(button.style, Object.fromEntries(Object.entries(position).map(([name, value]) => [name, value + 'px'])));
      chooseWith(button, slot, manual, true);
      return [button];
    }));
  }

  function render() {
    const value = mock.readState();
    const matchingHistory = value.history.filter(record => record.inputTable.source.mediaId === mediaId);
    if (value.history.length !== recordedHistoryCount) {
      const choices = matchingHistory.map((record, index) => {
        const option = node('option', `${timestamp(record.inputTable.source.timeMs)} · ${record.inputTable.turnId}`);
        option.value = String(index);
        return option;
      });
      const first = node('option', '目前回合');
      first.value = '';
      item('history').replaceChildren(first, ...choices);
      recordedHistoryCount = value.history.length;
      item('history').value = selectedHistory ?? '';
    }
    const inspected = selectedHistory === null ? null : matchingHistory[Number(selectedHistory)] ?? null;
    const table = inspected?.inputTable ?? value.observation;
    const advice = inspected?.decision ?? value.advice?.decision ?? null;
    const cutoff = table?.turn.canDiscard === true ? phaseTwoAdviceDeadline(table) : null;
    const at = now();
    const live = value.playing && inspected === null && cutoff !== null && at <= cutoff &&
      (table.turn.deadlineAtMs === null || at < table.turn.deadlineAtMs);
    const nextCutoff = live ? cutoff : null;
    if (nextCutoff !== displayedCutoff) {
      displayedCutoff = nextCutoff;
      window.clearTimeout(expiryTimer);
      if (nextCutoff !== null) expiryTimer = window.setTimeout(render, nextCutoff - at + 1);
    }
    const manual = live && !value.autoEnabled && (table.turn.candidateSlots ?? []).some(slot => mock.bindingFor(slot.id));
    const recommended = table?.turn.candidateSlots?.find(slot => slot.id === advice?.recommendedSlotId);
    item('auto').checked = value.autoEnabled;
    item('strategy-mode').value = strategy.mode;
    text('status', live && table.turn.advisoryOnly ? '聽牌選項仍在畫面上。這一手提供建議，等選項關閉再啟用模擬點牌。' : currentStatus);
    text('strategy', `${strategy.name} · ${modeLabels[strategy.mode]}`);
    text('strategy-reason', strategy.reason ?? '等待策略。');
    const nextMode = modeLabels[strategy.nextMode];
    item('next-strategy').hidden = !nextMode;
    if (nextMode) {
      const details = [strategy.nextReason ?? unknown];
      if (Number.isInteger(strategy.nextWinningStreak)) details.push(`連勝 ${strategy.nextWinningStreak}`);
      text('next-strategy', `下一局 ${nextMode} · ${details.join(' · ')}`);
    }
    text('countdown', Number.isInteger(table?.turn.countdownSeconds) ? `${table.turn.countdownSeconds} 秒` : unknown);
    text('turn', seats[table?.turn.activeSeat] ?? unknown);
    text('recommendation', `總推薦　${tileLabel(recommended?.tile)}`);
    const categories = advice?.recommendations;
    if (categories) {
      const choice = id => tileLabel(table?.turn.candidateSlots?.find(slot => slot.id === id)?.tile);
      text('categories', `攻守兼顧 ${choice(categories.balanced)} · 進攻首選 ${choice(categories.attack)} · 防守首選 ${choice(categories.defense)}`);
    }
    item('categories').hidden = !categories;
    item('locate').hidden = !inspected;
    item('history-status').hidden = !inspected;
    opponents.setVisible(inspected === null);
    if (inspected) text('history-status', `回看 ${timestamp(inspected.inputTable.source.timeMs)} 的既有建議 · ${inspected.inputTable.turnId}`);
    updateRows(live || inspected ? table : null, advice, manual);
    updateMarkers(live ? table : null, advice, manual);
  }

  function startRun(reason, preserveAuto) {
    runId = 'run-' + ++sourceNumber;
    if (!keepHistoryOnSeek) selectedHistory = null;
    keepHistoryOnSeek = false;
    recordedHistoryCount = -1;
    frame = null;
    firstActiveFrameAtMs = 0;
    outcomes = new Map();
    opponents.setReport(null);
    setOpponentOverlay(null);
    clock = window.performance.now();
    mock.beginRun(runId, mediaId, { preserveAuto });
    text('outcome', '尚無可確認的原片結算。');
    onRun({ runId, mediaId, reason });
  }

  function scheduleFrame() {
    if (frameCallback !== null || video.paused || video.seeking || !video.requestVideoFrameCallback) return;
    frameCallback = video.requestVideoFrameCallback((_, metadata) => {
      frameCallback = null;
      if (video.paused || video.seeking || video.playbackRate !== 1) return;
      frame = { video, runId, mediaId, mediaTimeMs: metadata.mediaTime * 1000, observedAtMs: now(),
        presentedFrames: metadata.presentedFrames, geometryVersion: 'geometry-' + geometryNumber };
      const sampled = frame;
      const handleFrameError = () => {
        if (sampled.runId === runId && sampled.geometryVersion === 'geometry-' + geometryNumber && !video.paused) {
          currentStatus = '影格分析暫時無法使用。';
          mock.invalidate('frame-error');
        }
      };
      try {
        Promise.resolve(onFrame(sampled)).catch(handleFrameError);
      } catch {
        handleFrameError();
      } finally {
        scheduleFrame();
      }
    });
  }

  function stopFrame() {
    if (frameCallback === null) return;
    video.cancelVideoFrameCallback(frameCallback);
    frameCallback = null;
  }

  function preserveHudPosition() {
    const hud = item('hud');
    if (!hud.hasAttribute('data-positioned')) return;
    const workbench = item('workbench');
    hud.style.left = `${Math.max(0, Math.min(Number.parseFloat(hud.style.left), workbench.clientWidth - hud.offsetWidth))}px`;
    hud.style.top = `${Math.max(0, Math.min(Number.parseFloat(hud.style.top), workbench.clientHeight - hud.offsetHeight))}px`;
  }

  function fitOpponentOverlay() {
    const { videoWidth: width, videoHeight: height } = video;
    const area = projectPhaseTwoSlot([0, 0, width, height], { width, height }, viewport);
    if (!area) return;
    for (const [property, value] of Object.entries(area)) opponentOverlay.style[property] = value + 'px';
  }

  function geometryChanged() {
    const next = { width: stage.clientWidth, height: stage.clientHeight };
    if (next.width === viewport.width && next.height === viewport.height) return;
    viewport = next;
    geometryNumber++;
    fitOpponentOverlay();
    preserveHudPosition();
    mock.invalidate('geometry-changed');
  }

  const observer = new window.ResizeObserver(geometryChanged);
  observer.observe(stage);
  let drag = null;
  const dragButton = item('drag');
  listen(dragButton, 'pointerdown', event => {
    if (event.button !== 0) return;
    const bounds = item('hud').getBoundingClientRect();
    const workbench = item('workbench').getBoundingClientRect();
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY,
      left: bounds.left - workbench.left, top: bounds.top - workbench.top };
    dragButton.setPointerCapture(event.pointerId);
  });
  listen(dragButton, 'pointermove', event => {
    if (!drag || drag.id !== event.pointerId || Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 3) return;
    const hud = item('hud');
    hud.dataset.positioned = '';
    hud.style.left = `${drag.left + event.clientX - drag.x}px`;
    hud.style.top = `${drag.top + event.clientY - drag.y}px`;
    preserveHudPosition();
  });
  for (const type of ['pointerup', 'pointercancel']) listen(dragButton, type, () => { drag = null; });
  listen(dragButton, 'click', event => {
    if (event.detail > 0) return;
    const hud = item('hud');
    delete hud.dataset.positioned;
    hud.style.left = hud.style.top = '';
  });

  listen(video, 'loadedmetadata', () => {
    fitOpponentOverlay();
    if (pendingStart !== null && pendingStart > 0) video.currentTime = pendingStart / 1000;
    pendingStart = null;
  });
  listen(video, 'resize', fitOpponentOverlay);
  listen(video, 'playing', () => {
    firstActiveFrameAtMs = now();
    selectedHistory = null;
    item('history').value = '';
    currentStatus = video.requestVideoFrameCallback ? '正在依原速分析影片。' : '瀏覽器無法逐影格分析。';
    mock.setPlaying(Boolean(video.requestVideoFrameCallback));
    scheduleFrame();
  });
  listen(video, 'pause', () => {
    stopFrame();
    currentStatus = video.ended ? '影片已播放完畢。' : '已暫停，可回看既有建議。';
    mock.setPlaying(false);
  });
  listen(video, 'waiting', () => {
    if (video.paused || video.seeking) return;
    stopFrame();
    currentStatus = '等待影片緩衝。';
    mock.setPlaying(false);
  });
  listen(video, 'seeking', () => {
    stopFrame();
    if (!seeking) startRun('seek', true);
    seeking = true;
    mock.invalidate('seek');
  });
  listen(video, 'seeked', () => {
    seeking = false;
    if (!video.paused) {
      mock.setPlaying(Boolean(video.requestVideoFrameCallback));
      scheduleFrame();
    }
  });
  listen(video, 'ended', () => {
    currentStatus = '影片已播放完畢。';
    stopFrame();
    mock.setPlaying(false);
  });
  listen(video, 'ratechange', () => {
    if (video.playbackRate === 1) return;
    video.playbackRate = 1;
    mock.invalidate('playback-rate-changed');
  });
  listen(video, 'emptied', () => mock.invalidate('media-emptied'));
  listen(video, 'error', () => {
    currentStatus = '影片無法播放。';
    mock.setPlaying(false);
  });
  listen(item('auto'), 'change', () => mock.setAuto(item('auto').checked));
  listen(item('strategy-mode'), 'change', () => {
    const mode = item('strategy-mode').value;
    mock.setStrategyVersion(strategy.version, { changed: true });
    onStrategyMode({ mode });
  });
  listen(item('style'), 'change', () => {
    mock.setStrategyVersion(strategy.version, { changed: true });
    onStrategyStyle({ styleName: item('style').value });
  });
  listen(item('history'), 'change', () => {
    selectedHistory = item('history').value === '' ? null : item('history').value;
    if (selectedHistory !== null && !video.paused) video.pause();
    render();
  });
  listen(item('locate'), 'click', () => {
    const history = mock.readState().history.filter(record => record.inputTable.source.mediaId === mediaId);
    const target = selectedHistory === null ? null : history[Number(selectedHistory)];
    if (target) {
      keepHistoryOnSeek = true;
      video.pause();
      video.currentTime = target.inputTable.source.timeMs / 1000;
    }
  });
  if (typeof onFile === 'function') {
    item('file-picker').hidden = false;
    listen(item('file'), 'change', () => {
      const file = item('file').files[0];
      if (file) onFile({ file });
    });
  }

  return Object.freeze({
    video,
    open({ src, mediaId: nextMedia, startTimeMs = 0 }) {
      stopFrame();
      video.pause();
      video.defaultPlaybackRate = video.playbackRate = 1;
      mediaId = nextMedia;
      pendingStart = startTimeMs;
      seeking = keepHistoryOnSeek = false;
      currentStatus = '播放影片開始分析。';
      text('action-status', '尚無模擬點牌。');
      delete item('action-status').dataset.mode;
      startRun('source', false);
      video.src = src;
    },
    now,
    receiveObservation(message) {
      if (message.type === 'table' && (message.observedAtMs < firstActiveFrameAtMs ||
        (message.geometry && message.geometry.version !== 'geometry-' + geometryNumber))) return false;
      if (!mock.receiveObservation(message)) return false;
      if (message.type === 'settlement') {
        setOpponentOverlay(null);
        const result = message.settlement;
        const previous = outcomes.get(result.id);
        const updated = { outcome: result.outcome ?? previous?.outcome, selfResult: result.selfResult ?? previous?.selfResult,
          netDelta: result.netDelta ?? previous?.netDelta };
        outcomes.set(result.id, updated);
        const types = { win: '胡牌', draw: '流局' };
        const fields = [types[updated.outcome] ?? unknown];
        if (updated.selfResult) fields.push(updated.selfResult === 'win' ? '本人勝' : '本人負');
        if (updated.netDelta != null) fields.push(`本人淨額 ${updated.netDelta}`);
        text('outcome', `原片結算　${fields.join(' · ')}`);
      }
      return true;
    },
    receiveDecision(decision, inputTable) {
      const accepted = mock.receiveDecision(decision, inputTable);
      if (accepted) onAdviceDisplayed({ decision, inputTable, displayedAtMs: mock.readState().history.at(-1).displayedAtMs });
      return accepted;
    },
    setStrategy(next) {
      const before = strategy;
      strategy = { ...strategy, ...next };
      if (before.version !== strategy.version || before.mode !== strategy.mode) {
        mock.setStrategyVersion(strategy.version, { changed: before.mode !== strategy.mode });
      } else render();
    },
    setStyleOptions({ styles, selected }) {
      item('style-picker').hidden = styles.length === 0;
      item('style').replaceChildren(...styles.map(name => { const option = node('option', name); option.value = name; return option; }));
      item('style').value = selected;
    },
    setOpponentWaits(report) {
      opponents.setReport(report);
      setOpponentOverlay(report);
    },
    setStatus(value) { currentStatus = value; render(); },
    readSession() {
      const value = mock.readState();
      return { runId, mediaId, playing: value.playing, strategy: { ...strategy }, autoEnabled: value.autoEnabled,
        observation: value.observation, decision: value.advice?.decision ?? null, frame, actions: value.actions,
        history: value.history, outcomes: [...outcomes.entries()] };
    },
    dispose() {
      listeners.abort();
      stopFrame();
      observer.disconnect();
      mock.invalidate('disposed');
      opponents.dispose();
      window.clearTimeout(expiryTimer);
      video.pause();
      root.replaceChildren();
    },
  });
}
