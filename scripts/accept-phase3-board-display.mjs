import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, open, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { isCliEntry } from '../src/shared/cli-entry.mjs';
import { mediaToolPath } from '../src/shared/media.mjs';
import { buildBoardReplayTimeline, verifyReplayMedia } from './render-phase3-board-replay.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const ids = ['P3A-01', 'P3A-02', 'P3A-03', 'P3A-04', 'P3A-05', 'P3A-06', 'P3A-07', 'P3A-GOAL'];
const recognizedNative = new Set(['windows-physical-practice', 'windows-physical-practice-observation']);
const state = (status, detail, evidence = []) => ({ status, detail, evidence });
const passed = (detail, evidence) => state('passed', detail, evidence);
const missing = (detail, evidence) => state('missing', detail, evidence);
const failed = (detail, evidence) => state('failed', detail, evidence);
const readJson = async path => JSON.parse(await readFile(path, 'utf8'));
const hasHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const within = (box, width, height) => Array.isArray(box) && box.length === 4 && box.every(Number.isFinite) &&
  box[0] >= 0 && box[1] >= 0 && box[2] > 0 && box[3] > 0 && box[0] + box[2] <= width && box[1] + box[3] <= height;

function insist(condition, detail) {
  if (!condition) throw new Error(detail);
}

async function fileDigest(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function readRows(path) {
  return (await readFile(path, 'utf8')).split(/\r?\n/u).flatMap((line, index) => {
    if (!line.trim()) return [];
    try {
      return [JSON.parse(line)];
    } catch (error) {
      throw new Error(`${path} 第 ${index + 1} 列不是 JSON。`, { cause: error });
    }
  });
}

function nodeScript(path, args) {
  return [process.execPath, join('scripts', path), ...args];
}

function npmScript(...args) {
  const local = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (process.env.npm_execpath && existsSync(process.env.npm_execpath)) return [process.execPath, process.env.npm_execpath, ...args];
  return process.platform === 'win32' ? [process.execPath, local, ...args] : ['npm', ...args];
}

async function recordCommand(output, label, command) {
  const log = join(output, label + '.log');
  const file = await open(log, 'wx');
  try {
    const [program, ...args] = command;
    const pathKey = Object.keys(process.env).find(key => key.toLowerCase() === 'path') ?? 'PATH';
    const env = { ...process.env, [pathKey]: [dirname(process.execPath), process.env[pathKey]].filter(Boolean).join(delimiter) };
    const result = await new Promise((finish, reject) => {
      const child = spawn(program, args, { cwd: repo, env, stdio: ['ignore', file.fd, file.fd], windowsHide: true });
      child.once('error', reject);
      child.once('close', (exitCode, signal) => finish({ exitCode, signal }));
    }).catch(error => ({ exitCode: null, error: error.message }));
    return { command, log, ...result };
  } finally {
    await file.close();
  }
}

export function evaluateBoardAcceptance({ raw, repeated, causality, geometry, experience, movie, suites }) {
  const checks = {};
  const isRaw = raw?.report?.source === 'windows-physical-board-display' && raw.report.version === 1 && raw.report.checks;
  const native = isRaw ? raw.report : null;
  const binding = native?.checks?.captureBinding;
  const dataStatus = !raw ? missing('缺少同局 Windows 原始擷取、顯示、牌桌和游標日誌。') :
    !native || binding === 'failed' ? failed('Windows 顯示與擷取來源核對失敗。', raw.evidence) :
    binding !== 'passed' ? missing('可核對的原始顯示資料不足。', raw.evidence) :
    !repeated ? missing('尚未用原始資料獨立重跑。', raw.evidence) :
    repeated.status !== 'passed' ? repeated :
    !causality ? missing('尚未以原始像素檢查截斷與完整資料的共同前綴。', raw.evidence) :
    causality.status !== 'passed' ? causality :
    passed('兩次獨立重跑一致，顯示逐筆對應原始影格及可用時間，未來畫面未改變較早結果。',
      [...raw.evidence, ...repeated.evidence, ...causality.evidence]);
  checks['P3A-01'] = dataStatus;
  const presentations = native?.displayPresentations;
  const discardSteps = native?.native?.steps?.filter(step => step.kind === 'discard');
  const completeAdvice = Array.isArray(presentations) && presentations.length > 0 && discardSteps?.length === presentations.length &&
    new Set(presentations.map(item => item.stepId)).size === presentations.length &&
    discardSteps.every(step => presentations.some(item => item.stepId === step.stepId)) &&
    presentations.every(item => item.candidateCount > 0 && item.seatLabelCount === 3 && item.nativeTileMarkerCount === 0 &&
      Number.isFinite(item.latencyMs) && item.latencyMs >= 0 && item.latencyMs <= 5000);
  checks['P3A-02'] = !native ? missing('需要實機推薦與獨立牌位核對。', raw?.evidence) :
    native.checks.compositorTiming === 'failed' || binding === 'failed' ? failed('候選牌位、公開資訊分析或顯示時間核對失敗。', raw.evidence) :
    binding === 'passed' && native.checks.compositorTiming === 'passed' && completeAdvice ?
      passed('獨立核對每次出牌前的瀏覽器候選、四家可見資訊和牌桌上的三個座位標籤。', raw.evidence) :
      missing('缺少可核對的完整候選與座位畫面。', raw.evidence);
  checks['P3A-03'] = geometry ?? missing('缺少 Windows 實際合成畫面的一般、移動與 125% 測試。');
  checks['P3A-04'] = experience ?? missing('缺少同一手切換及建議模式的實機證據。');
  checks['P3A-05'] = !native ? missing('缺少原生操作、後續畫面及獨立牌桌紀錄。', raw?.evidence) :
    native.checks.actionTimeline === 'failed' || native.checks.verifiedNativeRound === 'failed' ?
      failed('操作歷程有缺漏或與實機牌桌結果不符。', raw.evidence) :
      native.checks.actionTimeline === 'passed' && native.checks.verifiedNativeRound === 'passed' ?
        passed('實際操作逐筆對到送出、後續可見確認與結算。', raw.evidence) :
        missing('可獨立核對的操作樣本不足。', raw.evidence);
  checks['P3A-06'] = movie ?? missing('缺少同局完整同步影片和可播放的手機連結。');
  const suiteEvidence = suites?.map(item => item.log) ?? [];
  checks['P3A-07'] = !suites ? missing('尚未執行兩套完整回歸。') :
    suites.length !== 2 || suites.some(result => result.exitCode !== 0) ? failed('至少一套完整回歸未通過。', suiteEvidence) :
      repeated?.status !== 'passed' ? missing('完整回歸通過，仍缺正式實機的獨立重跑。', suiteEvidence) :
        passed('兩套完整回歸與正式實機獨立重跑都已通過。', [...suiteEvidence, ...repeated.evidence]);
  const incomplete = ids.slice(0, -1).filter(id => checks[id].status !== 'passed');
  const realCompletion = native?.passed === true && raw.result?.exitCode === 0 && native.native?.passed === true &&
    native.native.practiceMode === 'autonomous' && native.native.rounds?.length > 0 && completeAdvice;
  checks['P3A-GOAL'] = incomplete.some(id => checks[id].status === 'failed') || native?.passed === false ?
    failed('仍有必要驗收失敗。', raw?.evidence) : incomplete.length || !realCompletion ?
      missing('仍缺完整的自主實機操作或相關交付證據。', raw?.evidence) :
      passed('完整自主實機牌局、即時建議、原生操作及同局手機回放已串通。',
        [...checks['P3A-04'].evidence, ...checks['P3A-06'].evidence, ...raw.evidence]);
  return { passed: ids.every(id => checks[id].status === 'passed'), checks, incomplete };
}

async function verifyCausality(output, input) {
  const commands = [];
  const source = input.run && join(input.run, 'frames.ndjson');
  if (!source || !existsSync(source)) return { status: missing('缺少用於像素因果驗證的 Windows 原始紀錄。'), commands };
  const proof = input.causality ?? join(output, 'display-causality.json');
  const evidence = [source];
  if (!input.causality) {
    const result = await recordCommand(output, 'display-causality', nodeScript('verify-phase3-display-causality.mjs',
      ['--run', input.run, '--report', proof]));
    commands.push(result);
    evidence.push(result.log);
    if (result.exitCode !== 0) return { status: failed('以原始截圖驗證因果順序失敗。', [...evidence, proof].filter(existsSync)), commands };
  }
  if (!existsSync(proof)) return { status: missing('找不到原始像素因果驗證報告。', evidence), commands };
  evidence.push(proof);
  const report = await readJson(proof);
  const established = report.version === 1 && report.source === 'windows-practice-pixel-causality' &&
    report.passed === true && Number.isSafeInteger(report.frames) && report.frames > 1 &&
    Number.isSafeInteger(report.checkedPrefix) && report.checkedPrefix > 0 && report.checkedPrefix < report.frames &&
    Number.isSafeInteger(report.decisions) && report.decisions > 0 && Boolean(report.settlement) &&
    report.framesJournalSha256 === await fileDigest(source);
  return { status: established ? passed('兩次像素重跑與既知前綴一致。', evidence) :
    failed('像素因果驗證未通過，或並非本次實機紀錄。', evidence), commands };
}

async function runNativeChecks(output, { run, table, cursor }) {
  if (![run, table, cursor].every(path => path && existsSync(path)) ||
      !['frames.ndjson', 'display.ndjson', 'summary.json'].every(name => existsSync(join(run, name)))) return {};
  const sources = [join(run, 'frames.ndjson'), join(run, 'display.ndjson'), join(run, 'summary.json'), table, cursor];
  const hashes = await Promise.all(sources.map(fileDigest));
  const replicate = async (label) => {
    const verified = join(output, label + '.json');
    const command = nodeScript('verify-phase3-board-display.mjs',
      ['--run', run, '--table', table, '--cursor', cursor, '--report', verified]);
    const result = await recordCommand(output, label, command);
    const report = existsSync(verified) ? await readJson(verified) : null;
    return { report, result, evidence: [verified, result.log].filter(existsSync) };
  };
  const first = await replicate('native-display');
  const second = await replicate('native-display-repeat');
  const settled = await Promise.all(sources.map(fileDigest));
  const bound = isDeepStrictEqual(hashes, settled);
  const deterministic = Boolean(first.report && second.report && isDeepStrictEqual(first.report, second.report));
  const nativeSummary = await readJson(sources[2]);
  const physical = recognizedNative.has(nativeSummary.source) && nativeSummary.fixtureOnly !== true;
  const repeatEvidence = [...first.evidence, ...second.evidence];
  return {
    raw: { ...first, report: bound && physical ? first.report : null,
      sources: Object.fromEntries(sources.map((source, index) => [source, hashes[index]])) },
    repeated: bound && physical && deterministic ? passed('原始資料未變更，獨立重跑報告一致。', repeatEvidence) :
      failed('原始資料在驗收期間變更，缺少實機來源，或獨立重跑不一致。', repeatEvidence),
    commands: [first.result, second.result],
  };
}

async function checkedArtifact(proof, folder, type) {
  insist(typeof proof?.path === 'string' && hasHash(proof.sha256), `缺少 ${type} 的原始路徑或雜湊。`);
  const path = resolve(folder, proof.path);
  insist(await fileDigest(path) === proof.sha256, `${type} 的 SHA-256 與證據不符。`);
  if (type === '畫面') {
    const header = await open(path, 'r');
    try {
      const data = Buffer.alloc(24);
      const { bytesRead } = await header.read(data, 0, data.length, 0);
      insist(bytesRead === 24 && data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
        data.readUInt32BE(16) > 0 && data.readUInt32BE(20) > 0, '畫面不是可讀取的擷取 PNG。');
    } finally { await header.close(); }
  }
  return path;
}

function threeSeatCaptions(presentation) {
  return Array.isArray(presentation) && presentation.length === 3 &&
    presentation.every(mark => mark?.role === 'seat') &&
    ['left', 'top', 'right'].every(anchor => presentation.some(mark => mark.anchor === anchor));
}

async function verifyGeometry(path) {
  if (!path || !existsSync(path)) return missing('缺少 Windows 牌桌實際合成的尺寸、移動與避障證據。', path ? [path] : []);
  try {
    const report = await readJson(path);
    insist(report.version === 1 && report.source === 'windows-native-practice-overlay-fixture' && report.passed === true,
      'Windows 合成畫面來源或驗收結果不合格。');
    const checkNames = ['base', 'moved', 'scaled125', 'clickThrough', 'cleanRecognition', 'pulse', 'protectedChange',
      'resizeReselect', 'occlusion', 'background', 'clear'];
    const unfinished = checkNames.filter(name => report.checks?.[name] !== true && report.checks?.[name]?.passed !== true);
    insist(!unfinished.length, 'Windows 合成測試未通過 ' + unfinished.join(', '));
    const folder = dirname(path);
    const [source, engine, ...screens] = await Promise.all([
      checkedArtifact(report.sourceFrame, folder, '原始擷取'), checkedArtifact(report.engine, folder, '獨立牌譜'),
      ...['base', 'moved', 'scaled125'].map(key => checkedArtifact(report.checks[key].screen, folder, '畫面')),
    ]);
    const [base, moved, scaled] = ['base', 'moved', 'scaled125'].map(key => report.checks[key]);
    // Client-only screenshots can be identical when the board has moved but
    // its contents have stayed unchanged. Check the physical origin instead.
    insist(new Set(screens).size === 3 && [base, moved, scaled].every(entry => threeSeatCaptions(entry.presentation) &&
      entry.geometry?.foreground === true && Number.isSafeInteger(entry.geometry.processId)) &&
      base.geometry.processId === moved.geometry.processId &&
      (base.geometry.left !== moved.geometry.left || base.geometry.top !== moved.geometry.top) && scaled.scale === 1.25 &&
      Math.abs(scaled.board.width / base.board.width - 1.25) <= 0.01 &&
      scaled.screen.sha256 !== base.screen.sha256, '缺少三種實體合成畫面的獨立證據。');
    const engineRows = await readRows(engine);
    const opening = engineRows.find(row => row.seq === report.engine.seq);
    insist(opening?.type === 'ui.state' && opening.details?.discardSlots?.length === 17,
      '合成測試的原始畫面未對獨立的 17 牌位紀錄。');
    return { ...passed('已核對正常尺寸、移動與 125% 畫面、滑鼠穿透、擷取像素、防遮擋和失效清除。',
      [path, source, engine, ...screens]), diagnostic: { contentScale: scaled.scale,
      windowsDpi: scaled.geometry.dpi, windowsMonitorScale: scaled.geometry.monitorScale } };
  } catch (error) { return failed(error.message, [path]); }
}

export function verifyModeExercise(frameRows, displayRows, tableRows) {
  const frames = new Map(frameRows.filter(row => row.type === 'frame').map(row => [row.frame.index, row.frame]));
  const records = displayRows.filter(row => row.type === 'display');
  const models = records.map(row => row.model);
  const checked = model => {
    const frame = frames.get(model?.frameIndex);
    return frame?.source?.foreground === true && hasHash(frame.sha256) &&
      Number.isFinite(Date.parse(model.availableAt)) && Date.parse(model.availableAt) >= Date.parse(frame.observedAt) &&
      frame.source.version === model.geometryVersion && within(model.board, model.width, model.height) &&
      isDeepStrictEqual(model.board, frame.board);
  };
  const comparable = model => [model.roundId, model.turnId, model.decision?.recommendedSlotId,
    model.decision?.recommendations, model.decision?.candidates, model.seats, model.publicView];
  const freshlyPresented = model => model.overlay?.visible === true && model.overlay.frameIndex === model.frameIndex &&
    threeSeatCaptions(model.overlay.presentation);
  const visible = model => freshlyPresented(model) || (model.overlay?.visible === true &&
    model.overlay.retainedInFrameIndex === model.frameIndex && frames.get(model.frameIndex)?.overlayVisible === true &&
    models.some(prior => prior.frameIndex === model.overlay.frameIndex && freshlyPresented(prior) &&
      prior.geometryVersion === model.geometryVersion && prior.runId === model.runId && prior.matchId === model.matchId &&
      isDeepStrictEqual(prior.overlay.presentation, model.overlay.presentation)));
  const modes = records.map((record, index) => record.trigger === 'mode' ? index : null).filter(index => index !== null);
  const found = modes.flatMap((modeIndex, index) => {
    const side = models[modeIndex];
    // A queued frame can be captured with the attached overlay still on
    // screen while the mode command clears it. Require capture-side proof
    // for that one adjacent frame and compare the entire unchanged decision.
    const capturedWithOverlay = frames.get(side.frameIndex)?.overlayVisible === true;
    const before = models.slice(0, modeIndex).findLast(model => model.mode === 'attached' &&
      model.decision && visible(model) && checked(model) && model.geometryVersion === side.geometryVersion &&
      (model.frameIndex === side.frameIndex || capturedWithOverlay && model.frameIndex + 1 === side.frameIndex));
    const backIndex = modes[index + 1];
    const back = models[backIndex];
    if (!before || side.mode !== 'side' || side.overlay?.visible !== false || !checked(side) ||
      back?.mode !== 'attached' || !checked(back)) return [];
    const restored = models.slice(backIndex, modes[index + 2]).find(model => model.mode === 'attached' &&
      model.turnId === before.turnId && model.frameIndex > back.frameIndex && freshlyPresented(model) && checked(model));
    const keepsEventIds = model => (before.events ?? []).every(event => model.events?.some(item => item.id === event.id));
    if (![side, back, restored].every(model => model?.decision && keepsEventIds(model) &&
      isDeepStrictEqual(comparable(before), comparable(model)))) return [];
    return [{
      frameIndex: side.frameIndex, beforeFrame: before.frameIndex, restoredFrame: restored.frameIndex, turnId: before.turnId,
      times: [before, side, back, restored].map(item => Date.parse(item.availableAt)),
    }];
  });
  const sent = frameRows.filter(row => row.type === 'action-outcome' && row.action?.performed === true)
    .map(row => Date.parse(row.at));
  const offSamples = [];
  for (const [index, model] of models.entries()) {
    const after = models[index + 1];
    if (model.autoEnabled !== false || !model.decision || !checked(model) || !after || !checked(after)) continue;
    const from = Date.parse(model.availableAt);
    const until = Date.parse(after.availableAt);
    if (from >= until || sent.some(at => at >= from && at <= until)) continue;
    const start = tableRows.findLast(row => row.type === 'ui.state' && Date.parse(row.at) <= from);
    if (start?.details?.wait === 'your-discard' && String(start.details.activeSeat) === '0' &&
      start.details.discardSlots?.length === model.decision.candidates.length &&
      start.round === Number(String(model.roundId).split('-').at(-1)) &&
      start.turn === Number(String(model.turnId).split('-').at(-1))) {
      offSamples.push({ frameIndex: model.frameIndex, independentSeq: start.seq, durationMs: until - from });
    }
  }
  const extraInput = found.some(item => sent.some(at => at >= item.times[0] && at <= item.times.at(-1)));
  const optOutInput = sent.some(at => models.findLast(model => Date.parse(model.availableAt) <= at)?.autoEnabled === false);
  return { switches: found, offSamples, extraInput, optOutInput };
}

async function verifyExperience({ uiRun, uiTable, uiReceipt }) {
  if (![uiRun, uiTable, uiReceipt].every(path => path && existsSync(path)))
    return missing('尚缺同一手的實機切換、瀏覽器畫面或自動關閉時的獨立紀錄。');
  const paths = [join(uiRun, 'frames.ndjson'), join(uiRun, 'display.ndjson'), uiTable];
  try {
    const [frames, display, table] = await Promise.all(paths.map(readRows));
    const receipt = await readJson(uiReceipt);
    const browserSources = ['codex-iab-live-board-display', 'independent-headless-live-board-display'];
    insist(receipt.version === 1 && browserSources.includes(receipt.source) && receipt.passed === true &&
      receipt.displayJournalSha256 === await fileDigest(paths[1]) && receipt.tableJournalSha256 === await fileDigest(uiTable),
    '實機介面截圖未綁定本次顯示及獨立紀錄。');
    const observed = receipt.screenshots ?? receipt.samples?.map(sample => ({ ...sample, path: sample.screenshot }));
    insist(frames.some(row => row.type === 'native.start' && recognizedNative.has(row.source)) &&
      frames.at(-1)?.type === 'native.end' && frames.at(-1).failure === null &&
      Array.isArray(observed), '缺少完整的實機介面擷取。');
    const attached = observed.find(item => item.mode === 'attached');
    const side = observed.find(item => item.mode === 'side');
    const screens = await Promise.all([attached, side].map(item => checkedArtifact(item, dirname(uiReceipt), '畫面')));
    insist(screens[0] !== screens[1] && attached.sha256 !== side.sha256, '兩個模式需要各自的實際畫面。');
    const exercise = verifyModeExercise(frames, display, table);
    insist(!exercise.extraInput && !exercise.optOutInput, '切換介面或關閉自動模式期間送出了原生操作。');
    if (!exercise.switches.length || !exercise.offSamples.length)
      return missing('顯示紀錄未涵蓋同一巡的版面來回切換，或關閉自動出牌時可由獨立牌局核對的出牌窗口。',
        [uiReceipt, ...paths, ...screens]);
    return { ...passed('同一巡來回切換保留候選、等牌和事件，側邊板清除原標註，關閉自動後原生操作為零。',
      [uiReceipt, ...paths, ...screens]), samples: exercise };
  } catch (error) { return failed(error.message, [uiReceipt, ...paths]); }
}

function replayEvidenceIsCurrent(replay, captures, displays) {
  const timeline = buildBoardReplayTimeline(captures, displays);
  const anchor = replay.samples?.[0]?.portrait;
  if (replay.portrait?.checkedFrames !== timeline.samples.length ||
      !Number.isFinite(anchor?.eventTop) || !Number.isFinite(anchor?.analysisTop)) return false;
  return replay.samples?.length === timeline.samples.length && replay.displayRecords === timeline.displays.length &&
    replay.sourceImages === timeline.captures.length && replay.sourceGapCount === timeline.gaps.length &&
    timeline.samples.every((sample, index) => {
      const exported = replay.samples[index];
      const candidateSlots = sample.status === 'display' ? sample.model.decision?.candidates?.map(item => item.slotId) ?? [] : [];
      const portrait = exported?.portrait;
      return exported && exported.videoPtsMs === sample.videoPtsMs && exported.sourceTimeMs === sample.time &&
        exported.capture === (sample.capture?.frame.index ?? null) &&
        exported.sourceSha256 === (sample.capture?.frame.sha256 ?? null) && exported.status === sample.status &&
        exported.displayAvailableAt === (sample.model?.availableAt ?? null) &&
        exported.displayRecord === (sample.recordIndex === null ? null : sample.recordIndex + 1) &&
        exported.latestVisibleEventId === (sample.model?.events?.[0]?.id ?? null) &&
        portrait?.ownWaitsVisible === true && portrait.seatCards?.length === 5 &&
        Math.abs(portrait.eventTop - anchor.eventTop) <= 0.5 && Math.abs(portrait.analysisTop - anchor.analysisTop) <= 0.5 &&
        Array.isArray(portrait.candidateSlots) && isDeepStrictEqual(portrait.candidateSlots.toSorted(), candidateSlots.toSorted());
    });
}

async function phoneRange(url, bytes, expectedHash) {
  const address = new URL(url);
  insist(address.protocol === 'https:' && !address.username && !address.password && !address.hash &&
    address.hostname !== 'localhost', '請提供手機可開啟的 HTTPS MP4 連結。');
  const get = (headers = {}) => fetch(address, { headers, redirect: 'error', signal: AbortSignal.timeout(15_000) });
  for (const [start, end] of [[0, 1], [bytes - 2, bytes - 1]]) {
    const range = await get({ Range: `bytes=${start}-${end}` });
    insist(range.status === 206 && range.headers.get('content-range') === `bytes ${start}-${end}/${bytes}` &&
      /^video\/mp4(?:;|$)/iu.test(range.headers.get('content-type') ?? ''),
    '手機連結未正確回應 MP4 分段讀取。');
    insist((await range.arrayBuffer()).byteLength === 2, '手機連結的分段長度不符。');
  }
  const full = await get();
  insist(full.status === 200 && Number(full.headers.get('content-length')) === bytes && full.body,
    '手機連結的完整影片長度不符。');
  const hash = createHash('sha256');
  let read = 0;
  for await (const chunk of full.body) {
    read += chunk.length;
    insist(read <= bytes, '手機連結的影片超過預期大小。');
    hash.update(chunk);
  }
  insist(read === bytes && hash.digest('hex') === expectedHash, '手機連結取得的影片並非本次驗收影片。');
  return address.href;
}

async function phonePlayback(url, movie, output, phonePage) {
  const bundled = join(process.env.USERPROFILE ?? process.env.HOME ?? '', '.cache', 'codex-runtimes',
    'codex-primary-runtime', 'dependencies', 'node', 'node_modules', 'playwright');
  const { chromium } = require(process.env.OPEN_MAHJONG_PLAYWRIGHT ?? (existsSync(bundled) ? bundled : 'playwright'));
  const installedChrome = join(process.env.ProgramFiles ?? 'C:/Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe');
  const executablePath = process.env.OPEN_MAHJONG_PLAYBACK_BROWSER ??
    (process.platform === 'win32' && existsSync(installedChrome) ? installedChrome : undefined);
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true });
    page.setDefaultTimeout(15_000);
    const fixture = phonePage ? new URL(phonePage) : new URL('./open-mahjong-playback-proof.html', url);
    insist(fixture.origin === new URL(url).origin && !fixture.username && !fixture.password && !fixture.hash && fixture.href !== url,
      '手機播放頁面必須和驗收影片使用同一個 HTTPS 來源。');
    await page.route('**/*', async route => {
      const address = route.request().url();
      if (address === url || phonePage && address === fixture.href) await route.continue();
      else if (address === fixture.href) await route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><style>body{margin:0;background:#111}video{display:block;width:100%;height:auto}</style><video playsinline controls muted preload=metadata></video>',
      });
      else await route.abort();
    });
    await page.goto(fixture.href, { waitUntil: 'domcontentloaded' });
    const video = page.locator('video');
    const videoSource = await video.evaluate((element, { url, verifiedPage }) => {
      if (!verifiedPage) element.src = url;
      element.muted = true;
      element.preload = 'auto';
      element.play().catch(error => { element.dataset.playbackError = error.message; });
      return element.src || element.querySelector('source')?.src;
    }, { url, verifiedPage: Boolean(phonePage) });
    insist(videoSource === url, '手機播放頁面的影片網址不符。');
    await page.waitForFunction(() => {
      const element = document.querySelector('video');
      return element.readyState >= 2 || element.error || element.dataset.playbackError;
    });
    const playbackError = await video.evaluate(element => {
      element.pause();
      return element.error?.message ?? element.dataset.playbackError ?? null;
    });
    insist(!playbackError, '手機瀏覽器播放失敗。' + (playbackError ?? ''));
    const dimensions = await video.evaluate(element => ({
      width: element.videoWidth, height: element.videoHeight, playerWidth: element.getBoundingClientRect().width,
      durationMs: element.duration * 1000,
    }));
    insist(dimensions.width === movie.media.width && dimensions.height === movie.media.height &&
      dimensions.playerWidth >= 320 && Math.abs(dimensions.durationMs - movie.media.durationMs) < 5,
    '手機尺寸播放器未解出同一部影片。');
    const firstAdvice = movie.samples.find(sample => sample.recommendedSlotId);
    insist(firstAdvice, '影片缺少可在手機上核對的推薦畫面。');
    const screenshot = join(output, 'phone-playback.png');
    for (const [index, at] of [firstAdvice.videoPtsMs / 1000, movie.media.durationMs / 1000 - 0.1].entries()) {
      await video.evaluate((element, time) => { element.currentTime = Math.max(0, time); }, at);
      await page.waitForFunction(time => {
        const element = document.querySelector('video');
        return !element.seeking && element.readyState >= 2 && Math.abs(element.currentTime - time) < 0.05;
      }, at);
      if (!index) await page.screenshot({ path: screenshot });
    }
    return { dimensions, screenshot };
  } finally { await browser.close(); }
}

async function verifyMovie(output, { run, replayDirectory, phoneUrl, phonePage }) {
  const evidence = [];
  const commands = [];
  if (!run || !existsSync(join(run, 'display.ndjson')) || !existsSync(join(run, 'summary.json'))) {
    return { status: missing('缺少可匯出的同局實機畫面及顯示紀錄。'), commands };
  }
  try {
    const directory = replayDirectory ?? join(output, 'replay');
    if (!replayDirectory) {
      const result = await recordCommand(output, 'render-replay', nodeScript('render-phase3-board-replay.mjs',
        ['--run', run, '--output', directory]));
      commands.push(result);
      evidence.push(result.log);
      insist(result.exitCode === 0, '同局影片匯出或驗證失敗。');
    }
    const verification = join(directory, 'verification.json');
    const video = join(directory, 'phase3-board-replay.mp4');
    evidence.push(verification, video);
    const replay = await readJson(verification);
    const [frames, display, summary] = ['frames.ndjson', 'display.ndjson', 'summary.json'].map(name => join(run, name));
    insist(replay.version === 1 && replay.source === 'windows-physical-practice-composited-replay' &&
      replay.frameJournalSha256 === await fileDigest(frames) && replay.displayJournalSha256 === await fileDigest(display) &&
      replay.summarySha256 === await fileDigest(summary) && replay.media?.hasFastStart === true &&
      replay.media.sha256 === await fileDigest(video) && replay.settlements?.length > 0,
    '影片未綁定本次實際牌局的擷取、顯示及結算。');
    insist(replayEvidenceIsCurrent(replay, await readRows(frames), await readRows(display)),
      '影片時序、候選牌位或直式版面證據與原始牌局紀錄不符。');
    const probe = await recordCommand(output, 'decode-replay', [mediaToolPath('ffprobe'), '-v', 'error',
      '-threads', '1', '-count_frames', '-show_streams', '-show_frames', '-show_format',
      '-show_entries', 'frame=best_effort_timestamp:stream=codec_type,codec_name,pix_fmt,width,height,time_base,nb_read_frames,has_b_frames:format=duration',
      '-of', 'json', video]);
    commands.push(probe);
    evidence.push(probe.log);
    insist(probe.exitCode === 0, '同步影片無法完整解碼。');
    const metrics = verifyReplayMedia(await readJson(probe.log), replay.samples.map(sample => ({
      time: sample.sourceTimeMs, videoPtsMs: sample.videoPtsMs,
    })), replay.media);
    if (!phoneUrl) return { status: missing('同局影片已解碼，尚缺可從手機讀取的 HTTPS MP4 連結。', evidence),
      metrics, commands };
    const url = await phoneRange(phoneUrl, replay.media.bytes, replay.media.sha256);
    const playback = await phonePlayback(url, replay, output, phonePage);
    evidence.push(playback.screenshot);
    return { status: passed('原始影格與實際顯示時間逐筆吻合，影片完整解碼並以手機尺寸驗證播放和分段讀取。',
      evidence), metrics, playback, commands };
  } catch (error) { return { status: failed(error.message, evidence.filter(existsSync)), commands }; }
}

async function optionsFor(values) {
  const manifestPath = values.manifest ? resolve(values.manifest) : null;
  const manifest = manifestPath ? await readJson(manifestPath) : {};
  insist(!manifestPath || manifest.version === 1, '驗收輸入清單必須使用 version 1。');
  const file = (flag, key = flag) => {
    if (values[flag]) return resolve(values[flag]);
    const value = manifest[key];
    return value ? resolve(dirname(manifestPath), value) : null;
  };
  return {
    run: file('run'), table: file('table'), cursor: file('cursor'), geometryReport: file('geometry-report', 'geometryReport'),
    uiRun: file('ui-run', 'uiRun'), uiTable: file('ui-table', 'uiTable'), uiReceipt: file('ui-receipt', 'uiReceipt'),
    causality: file('causality'),
    replayDirectory: file('replay-directory', 'replayDirectory'), phoneUrl: values['phone-url'] ?? manifest.phoneUrl,
    phonePage: values['phone-page'] ?? manifest.phonePage,
    output: resolve(values.output ?? join('output', 'phase3-board-acceptance', new Date().toISOString().replace(/[:.]/gu, '-'))),
    manifest: manifestPath, skipSuites: values['skip-suites'] === true,
  };
}

async function captureOutcome(label, perform, commands, errors) {
  try {
    const result = await perform();
    commands.push(...result.commands ?? []);
    return result;
  } catch (error) {
    errors.push({ label, error: error.message });
    return { status: failed(error.message) };
  }
}

export async function acceptPhase3BoardDisplay(input) {
  const { output } = input;
  await mkdir(dirname(output), { recursive: true });
  await mkdir(output);
  const commands = [];
  const errors = [];
  const installedGit = join(process.env.ProgramFiles ?? 'C:/Program Files', 'Git', 'cmd', 'git.exe');
  const git = process.env.OPEN_MAHJONG_GIT ?? (process.platform === 'win32' && existsSync(installedGit) ? installedGit : 'git');
  const revisionCommand = await recordCommand(output, 'revision', [git, 'rev-parse', 'HEAD']);
  commands.push(revisionCommand);
  const revision = revisionCommand.exitCode === 0 ? (await readFile(revisionCommand.log, 'utf8')).trim() : null;
  const native = await captureOutcome('Windows 擷取及獨立複核', () => runNativeChecks(output, input), commands, errors);
  const causal = await captureOutcome('原始像素因果驗證', () => verifyCausality(output, input), commands, errors);
  const geometry = await verifyGeometry(input.geometryReport);
  const experience = await verifyExperience({
    uiRun: input.uiRun ?? input.run, uiTable: input.uiTable ?? input.table, uiReceipt: input.uiReceipt,
  });
  const movie = await captureOutcome('同步影片及手機播放', () => verifyMovie(output, input), commands, errors);
  const suites = [];
  if (!input.skipSuites) {
    for (const [label, args] of [['npm-test', ['test']], ['npm-test-simulator', ['run', 'test:simulator']]]) {
      const result = await recordCommand(output, label, npmScript(...args));
      suites.push(result);
      commands.push(result);
    }
  }
  const report = evaluateBoardAcceptance({
    raw: native.raw,
    repeated: native.repeated ?? (native.status?.status === 'failed' ? native.status : null), causality: causal.status,
    geometry, experience, movie: movie.status, suites: input.skipSuites ? null : suites,
  });
  if (native.status?.status === 'failed') {
    report.checks['P3A-01'] = native.status;
    report.checks['P3A-GOAL'] = failed('正式實機來源驗證無法完成。');
  }
  if (input.skipSuites) report.checks['P3A-07'] = state('skipped', '本次要求跳過兩套完整回歸，目標驗收維持未通過。');
  const result = {
    version: 1, source: 'phase3-board-display-acceptance', revision, ...report, commands, errors,
    inputs: {
      manifest: input.manifest, run: input.run, table: input.table, cursor: input.cursor,
      geometryReport: input.geometryReport, causality: input.causality, uiRun: input.uiRun ?? input.run, uiTable: input.uiTable ?? input.table,
      uiReceipt: input.uiReceipt, replayDirectory: input.replayDirectory,
      ...(input.phoneUrl && { phoneUrl: String(input.phoneUrl).split(/[?#]/u)[0] }),
    },
    sourceHashes: native.raw?.sources ?? null,
    movie: { metrics: movie.metrics ?? null, playback: movie.playback ?? null },
    uiExercise: experience.samples ?? null,
  };
  const reportPath = join(output, 'summary.json');
  await writeFile(reportPath, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  return { ...result, reportPath };
}

if (isCliEntry(import.meta.url)) {
  const { values } = parseArgs({ options: {
    manifest: { type: 'string' }, output: { type: 'string' }, run: { type: 'string' }, table: { type: 'string' },
    cursor: { type: 'string' }, 'geometry-report': { type: 'string' }, 'ui-run': { type: 'string' },
    'ui-table': { type: 'string' }, 'ui-receipt': { type: 'string' }, 'replay-directory': { type: 'string' }, causality: { type: 'string' },
      'phone-url': { type: 'string' }, 'phone-page': { type: 'string' }, 'skip-suites': { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log('Usage: node scripts/accept-phase3-board-display.mjs [--manifest <v1.json>] [--run <native-directory> --table <engine.ndjson> --cursor <cursor.ndjson>]\n' +
      '  [--geometry-report <native-overlay-report.json>] [--ui-run <observe-run> --ui-table <engine.ndjson> --ui-receipt <iab.json>]\n' +
        '  [--replay-directory <existing-export>] [--causality <existing-pixel-report.json>] [--phone-url <HTTPS direct MP4>] [--phone-page <same-origin page>] [--output <new-directory>] [--skip-suites]');
  } else {
    try {
      const result = await acceptPhase3BoardDisplay(await optionsFor(values));
      for (const [id, check] of Object.entries(result.checks)) console.log(id, check.status, check.detail);
      console.log(result.reportPath);
      if (!result.passed) process.exitCode = 1;
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
