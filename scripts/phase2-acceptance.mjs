import { isCliEntry } from '../src/shared/cli-entry.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { servePhaseTwo } from '../src/phase2/phase2-server.mjs';
import { verifyPolicyInBrowser } from '../test/browser/phase2-policy-browser-check.mjs';
import { recordRoundDiscardTiming, readRoundDiscardTiming } from '../test/browser/phase2-round-timing.mjs';
import { projectPhaseTwoSlot } from '../src/phase2/phase2-mock.mjs';

const require = createRequire(import.meta.url);
const reference = {
  opening: { atMs: 5995.545209425399, endsAtMs: 8775.602485304214, firstDiscard: 'C', corroboratedAtMs: 9127.296478355411 },
  // W2 is a witnessed, longer unprompted interval after the first discard.
  midgame: { seekMs: 12000, atMs: 14670.663696806283, endsAtMs: 15909.966337860697 },
};

function loadBrowserDriver() {
  const bundled = process.env.USERPROFILE && join(process.env.USERPROFILE, '.cache', 'codex-runtimes',
    'codex-primary-runtime', 'dependencies', 'node', 'node_modules', 'playwright');
  for (const path of [process.env.OPEN_MAHJONG_PLAYWRIGHT, 'playwright', bundled].filter(Boolean)) {
    try { return require(path); } catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND') throw error;
    }
  }
  throw new Error('找不到 Playwright。請設定 OPEN_MAHJONG_PLAYWRIGHT 為本機模組路徑。');
}

function browserPath(executable) {
  if (executable || process.env.OPEN_MAHJONG_BROWSER) return executable || process.env.OPEN_MAHJONG_BROWSER;
  if (process.platform === 'win32' && process.env.ProgramFiles) {
    return join(process.env.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe');
  }
  return undefined;
}

const readEvidence = page => page.evaluate(() => window.phaseTwo.evidence());

function verifyNodeTests({ manifest, profileSource, pdfDirectory }) {
  const env = { ...process.env };
  if (!env.OPEN_MAHJONG_PHASE2_ROUND_ONE && manifest) env.OPEN_MAHJONG_PHASE2_ROUND_ONE = dirname(resolve(manifest));
  if (!env.OPEN_MAHJONG_PHASE2_PDF_DIR && (pdfDirectory || profileSource)) {
    env.OPEN_MAHJONG_PHASE2_PDF_DIR = pdfDirectory || dirname(resolve(profileSource));
  }
  if (!env.OPEN_MAHJONG_PHASE2_PROFILE_SOURCE && profileSource) env.OPEN_MAHJONG_PHASE2_PROFILE_SOURCE = resolve(profileSource);
  const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', 'test/**/*.test.mjs'], {
    cwd: new URL('../', import.meta.url), env, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, windowsHide: true,
  });
  assert.equal(run.status, 0, run.error?.message ?? run.stdout + run.stderr);
  const counts = Object.fromEntries([...run.stdout.matchAll(/^# (tests|pass|fail|skipped) (\d+)\r?$/gmu)]
    .map(([, name, value]) => [name, Number(value)]));
  assert.ok(counts.tests > 0 && counts.pass > 0 && counts.fail === 0, '找不到完整的回歸測試結果。');
  return { ...counts, firstRoundArtifactsChecked: Boolean(env.OPEN_MAHJONG_PHASE2_ROUND_ONE),
    pdfSourcesChecked: Boolean(env.OPEN_MAHJONG_PHASE2_PDF_DIR) };
}

async function startPage(context, url) {
  const page = await context.newPage();
  await page.goto(url);
  await page.waitForFunction(() => window.phaseTwo && Number.isFinite(document.querySelector('#phase2-video')?.duration));
  await page.locator('#phase2-video').evaluate(video => { video.muted = true; });
  await page.evaluate(() => {
    window.phaseTwoRendered = { first: null, selected: null };
    document.addEventListener('phase2-advice-displayed', ({ detail: decision }) => {
      const rows = document.querySelectorAll('#phase2-candidates tr[data-slot-id]');
      const stage = document.querySelector('#phase2-stage');
      if (rows.length !== decision.candidates.length || rows.length === 0 || !stage.offsetWidth) return;
      const marker = document.querySelector('#phase2-markers [data-recommended]');
      const rect = marker?.getBoundingClientRect();
      const stageRect = stage.getBoundingClientRect();
      const rendered = { computedAtMs: decision.computedAtMs, atMs: window.phaseTwo.now(),
        viewport: { width: stage.clientWidth, height: stage.clientHeight },
        marker: rect ? { left: rect.left - stageRect.left, top: rect.top - stageRect.top, width: rect.width, height: rect.height,
          risk: marker.dataset.risk, slotId: marker.dataset.slotId } : null };
      window.phaseTwoRendered.first ??= rendered;
      if (decision.recommendedSlotId !== null && marker) window.phaseTwoRendered.selected ??= rendered;
    });
  });
  return page;
}

async function waitForSuggestion(page, { withSelection = false, timeout = 18000 } = {}) {
  const kind = withSelection ? 'selected' : 'first';
  await page.waitForFunction(key => window.phaseTwoRendered[key] !== null, kind, { timeout });
  const { session } = await readEvidence(page);
  const rendered = await page.evaluate(key => window.phaseTwoRendered[key], kind);
  const item = session.history.find(({ decision }) => decision.computedAtMs === rendered.computedAtMs);
  return { ...item, displayedAtMs: rendered.atMs, marker: rendered.marker, viewport: rendered.viewport };
}

async function recordFirstPresentedAnchor(page, eligibleMediaMs) {
  await page.evaluate(targetMs => {
    const video = document.querySelector('#phase2-video');
    window.phaseTwoAnchor = null;
    function check(_now, frame) {
      const mediaTimeMs = frame.mediaTime * 1000;
      if (mediaTimeMs + 0.01 < targetMs) video.requestVideoFrameCallback(check);
      else window.phaseTwoAnchor = { mediaTimeMs, atMs: window.phaseTwo.now() };
    }
    video.requestVideoFrameCallback(check);
  }, eligibleMediaMs);
}

async function verifySuggestion(page, history, anchor) {
  const { inputTable: { source, turn, availableAtMs }, decision, displayedAtMs } = history;
  const first = await page.evaluate(() => window.phaseTwoAnchor);
  assert.ok(first && first.mediaTimeMs >= anchor.atMs - 0.01 && first.mediaTimeMs < anchor.atMs + 300,
    '瀏覽器未呈現獨立標註的可出牌時間窗。');
  assert.ok(source.timeMs >= anchor.atMs - 100, '建議出現在已標註的可出牌時間窗之前。');
  assert.deepEqual(decision.candidates.map(candidate => candidate.slotId), turn.candidateSlots.map(slot => slot.id));
  assert.equal(decision.sourceFrameIndex, source.frameIndex);
  assert.ok(displayedAtMs >= availableAtMs);
  const latencyMs = displayedAtMs - first.atMs;
  assert.ok(latencyMs >= -2, '量測不得早於合法出牌影格。');
  assert.ok(latencyMs <= 5000, '完整建議超過五秒。');
  assert.ok(turn.deadlineAtMs === null || displayedAtMs < turn.deadlineAtMs, '完整建議晚於出牌期限。');
  assert.ok(source.timeMs < anchor.endsAtMs, '建議使用了已標註的操作視窗之外的影格。');
  return { frameIndex: source.frameIndex, timeMs: source.timeMs, first, latencyMs: Math.max(0, latencyMs),
    visibleWindowMs: anchor.endsAtMs - anchor.atMs, slots: decision.candidates.length };
}

export async function proveExpiredFrame(context, url) {
  const page = await startPage(context, url);
  let heldFrame = null;
  try {
    await page.route('**/phase2-frame', async route => {
      const { index } = route.request().postDataJSON();
      if (heldFrame === null && index >= 358 && index <= 450) {
        heldFrame = index;
        await new Promise(resolve => setTimeout(resolve, 5300));
      }
      await route.continue().catch(error => {
        if (!page.isClosed()) throw error;
      });
    });
    const video = page.locator('#phase2-video');
    await video.evaluate(video => { video.currentTime = 6.03; });
    await page.waitForFunction(() => !document.querySelector('#phase2-video').seeking);
    await page.locator('#phase2-auto').check();
    await video.evaluate(video => video.play());
    await page.waitForFunction(() => window.phaseTwo.evidence().sampling.expired >= 1, null, { timeout: 12000 });
    const evidence = await readEvidence(page);
    assert.ok(heldFrame !== null);
    assert.equal(evidence.actions.length, 0);
    assert.equal(evidence.session.decision, null);
    return { id: 'expired-frame', covers: ['U2', 'U3'], heldFrame, expired: evidence.sampling.expired, actions: 0 };
  } catch (error) {
    const evidence = await readEvidence(page).catch(() => null);
    throw new Error(`逾時注入未通過，影格 ${heldFrame ?? '尚未候選'}。${JSON.stringify(evidence?.sampling)}`, { cause: error });
  } finally {
    await page.close();
  }
}

export async function acceptPhaseTwo(options) {
  const server = await servePhaseTwo(options);
  let browser;
  let context;
  const cases = [];
  const pageErrors = [];
  const unexpectedRequests = [];
  let nodeTests;
  try {
    const oracle = JSON.parse(await readFile(new URL('../fixtures/phase-two-round-one.json', import.meta.url), 'utf8'));
    assert.equal(server.config.mediaId, oracle.source.files['round.mp4'], '獨立驗收樣本須為已封存的第 1 局影片。');
    assert.equal(server.config.originalOffsetFrame, oracle.source.offsets.frameIndex, '未核對裁切片的原片幀號。');
    assert.equal(server.config.originalOffsetMs, oracle.source.offsets.timeMs, '未核對裁切片的原片時間。');
    nodeTests = verifyNodeTests(options);
    assert.ok(nodeTests.skipped === 0 && nodeTests.pdfSourcesChecked && nodeTests.firstRoundArtifactsChecked,
      '驗收需要可用的本機 Git、第 1 局原始驗收檔案及教材 PDF。');
    const { chromium } = loadBrowserDriver();
    browser = await chromium.launch({ headless: true, executablePath: browserPath(options.browser) });
    context = await browser.newContext({ viewport: { width: 1200, height: 850 }, serviceWorkers: 'block' });
    context.on('page', page => page.on('pageerror', error => pageErrors.push(error.message)));
    const origin = new URL(server.url).origin;
    await context.route(url => url.origin !== origin, route => {
      unexpectedRequests.push(route.request().url());
      return route.abort();
    });

    const page = await startPage(context, server.url);
    const initial = (await readEvidence(page)).session;
    assert.equal(initial.autoEnabled, false);
    assert.equal(initial.strategy.mode, 'offense');
    const handle = await page.locator('#phase2-drag').boundingBox();
    const beforeDrag = await page.locator('#phase2-hud').boundingBox();
    assert.ok(handle && beforeDrag);
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2 - 95, handle.y + handle.height / 2 + 30, { steps: 6 });
    await page.mouse.up();
    const afterDrag = await page.locator('#phase2-hud').boundingBox();
    assert.ok(Math.abs(beforeDrag.x - afterDrag.x) + Math.abs(beforeDrag.y - afterDrag.y) >= 15,
      '工具浮窗未跟隨拖曳。');
    await recordFirstPresentedAnchor(page, reference.opening.atMs);
    await recordRoundDiscardTiming(page, oracle.discardWindows, server.config.frameTimesMs, server.config.originalOffsetFrame);
    await page.locator('#phase2-video').evaluate(video => video.play());
    const opening = await waitForSuggestion(page);
    const partial = await verifySuggestion(page, opening, reference.opening);
    assert.equal(await page.locator('#phase2-video').evaluate(video => video.playbackRate), 1);
    assert.ok(await page.locator('#phase2-hud').isVisible());
    const manual = await page.evaluate(excludedFace => {
      const { session, actions } = window.phaseTwo.evidence();
      const priorActions = actions.length;
      const slot = session.observation?.turn.candidateSlots?.find(candidate => candidate.tile && candidate.tile !== excludedFace);
      if (!slot) return null;
      const marker = document.querySelector('#phase2-markers button[data-slot-id="' + CSS.escape(slot.id) + '"]');
      marker?.click();
      return priorActions === 0 ? window.phaseTwo.evidence().actions[0] ?? null : null;
    }, reference.opening.firstDiscard);
    assert.equal(manual?.mode, 'manual', '建議模式要可由本人選擇另一張牌。');
    assert.notEqual(manual.tile, reference.opening.firstDiscard);
    assert.equal(manual.source.originalFrameIndex - server.config.originalOffsetFrame, manual.source.frameIndex);
    const openingComplete = await waitForSuggestion(page, { withSelection: true });
    const openingResult = await verifySuggestion(page, openingComplete, reference.opening);
    cases.push({ id: 'opening', covers: ['U1', 'U2', 'U8'], ...openingResult, firstComparisonMs: partial.latencyMs });

    const readyWindow = oracle.discardWindows.find(window => window.advisoryOnly);
    const beforeReadyMs = server.config.frameTimesMs[readyWindow.startFrame] - 1000;
    const afterReadyMs = server.config.frameTimesMs[readyWindow.endFrame];
    await page.waitForFunction(time => document.querySelector('#phase2-video').currentTime * 1000 >= time, beforeReadyMs);
    await page.locator('#phase2-auto').check();
    await page.waitForFunction(time => document.querySelector('#phase2-video').currentTime * 1000 >= time, afterReadyMs);
    await page.locator('#phase2-auto').uncheck();

    await page.waitForFunction(() => document.querySelector('#phase2-video').ended, null, { timeout: 100000 });
    const full = await readEvidence(page);
    const waits = await page.evaluate(() => {
      const reports = window.phaseTwo.waitEvidence();
      const discardReports = reports.filter(report => report.events.some(event => event.type === 'discard'));
      function validGroups({ tiles, waitGroups }) {
        if (!waitGroups || !Array.isArray(waitGroups.groups)) return false;
        const { basis, groups } = waitGroups;
        if (basis === 'unknown') return groups.length === 0 && !tiles.some(tile => tile.estimatedProbability > 0);
        const supported = tiles.filter(tile => tile.estimatedProbability > 0).map(tile => tile.tile).sort();
        const grouped = groups.flatMap(group => group.tiles).sort();
        if (supported.join(',') !== grouped.join(',')) return false;
        if (basis === 'observed-waits') return groups.every(group => group.share === null);
        return basis === 'equal-candidates' && groups.length > 0 &&
          new Set(groups.map(group => group.id)).size === groups.length &&
          groups.every(group => group.share === 1 / groups.length);
      }
      return {
        reports: reports.length,
        discardReports: discardReports.length,
        withThreeSeats: reports.every(report => report.seats.length === 3 &&
          report.seats.every(seat => new Set(seat.tiles.map(entry => entry.tile)).size === 34)),
        groupShares: reports.every(report => [...report.seats, report.selfRead].every(validGroups)),
        positionEstimates: ['left', 'top', 'right'].every(position => reports.some(report =>
          report.seats.some(seat => seat.position === position &&
            seat.tiles.some(entry => entry.probabilityKind === 'shape-model' && Number.isFinite(entry.estimatedProbability))))),
        publicSelf: reports.every(report => report.selfRead?.visibility === 'public-only' &&
          report.selfRead.target === 'bottom' && report.selfRead.tiles.length === 34 &&
          report.selfRead.tiles.every(tile => tile.probabilityKind === 'shape-model' || tile.probabilityKind === null) &&
          report.selfRead.availableAtMs <= report.availableAtMs),
        ownDiscardUpdate: discardReports.some(report => report.events.some(event => event.type === 'discard' &&
          event.position === 'bottom') && report.selfRead.source.frameIndex === report.source.frameIndex &&
          report.selfRead.tiles.some(tile => tile.probabilityKind === 'shape-model')),
        causal: discardReports.every(report => report.events.every(event => event.timeMs <= report.source.timeMs)),
      };
    });
    assert.ok(waits.reports > 0 && waits.discardReports > 0 && waits.withThreeSeats && waits.groupShares && waits.positionEstimates &&
      waits.publicSelf && waits.ownDiscardUpdate && waits.causal,
    'Confirmed discards must update both wait perspectives at their available frame.');
    cases.push({ id: 'opponent-waits-event-stream', covers: ['U2'], ...waits });
    const roundWindows = await readRoundDiscardTiming(page);
    cases.push({ id: 'all-round-discard-windows', covers: ['U2', 'U3'], windows: roundWindows });
    assert.deepEqual(roundWindows.filter(window => window.latencyMs === null).map(window => window.id), [],
      'An independently labeled own discard window missed a complete matching recommendation.');
    assert.deepEqual(roundWindows.filter(window => (window.advisoryOnly || window.advisoryStartFrame !== undefined) &&
      window.advisoryAdvice === null).map(window => window.id), [],
    'An optional ready tray missed a timely recommendation tied to its own frame with disabled tile buttons.');
    assert.ok(full.actions.every(action => action.mode !== 'automatic'), 'Optional ready tray must remain advisory.');
    const recordedDiscard = full.observations.find(message => message.type === 'discard' &&
      message.discard.position === 'bottom' && message.discard.tile === reference.opening.firstDiscard &&
      message.source.timeMs >= reference.opening.endsAtMs - 100 && message.source.timeMs <= reference.opening.corroboratedAtMs + 100);
    const results = full.observations.filter(message => message.type === 'settlement');
    assert.ok(recordedDiscard, '手動選牌後仍要讀到影片本來的捨牌。');
    assert.ok(results.length > 0 && results.every(event => event.settlement.outcome === 'win'));
    assert.equal(new Set(results.map(event => event.settlement.id)).size, 1);
    assert.match(await page.locator('#phase2-outcome').textContent(), /胡牌/u);
    assert.match(await page.locator('#phase2-next-strategy').textContent(), /下一局/u);
    cases.push({ id: 'unchanged-original-video', covers: ['U4', 'U10'], mock: manual, original: recordedDiscard,
      settlement: results.at(-1), recordedEvents: full.observations.length });

    const midgame = await startPage(context, server.url);
    const video = midgame.locator('#phase2-video');
    await video.evaluate((video, timeMs) => { video.currentTime = timeMs / 1000; }, reference.midgame.seekMs);
    await midgame.waitForFunction(() => !document.querySelector('#phase2-video').seeking);
    await midgame.locator('#phase2-strategy-mode').selectOption('defense');
    assert.equal((await readEvidence(midgame)).session.strategy.mode, 'defense');
    await midgame.locator('#phase2-strategy-mode').selectOption('offense');
    assert.equal((await readEvidence(midgame)).session.strategy.mode, 'offense');
    cases.push({ id: 'manual-mode-switch', covers: ['U5'] });
    await midgame.locator('#phase2-auto').check();
    await recordFirstPresentedAnchor(midgame, reference.midgame.atMs);
    await video.evaluate(video => video.play());
    const later = await waitForSuggestion(midgame, { withSelection: true, timeout: 25000 });
    const laterResult = await verifySuggestion(midgame, later, reference.midgame);
    assert.ok(laterResult.timeMs >= reference.midgame.atMs);
    await midgame.waitForFunction(() => window.phaseTwo.evidence().actions.some(action => action.mode === 'automatic'));
    const beforePause = await readEvidence(midgame);
    const completed = beforePause.actions.filter(action => action.mode === 'automatic');
    const matchingSlot = later.inputTable.turn.candidateSlots.find(slot => slot.id === later.decision.recommendedSlotId);
    assert.ok(matchingSlot?.bounds);
    assert.equal(later.marker?.slotId, matchingSlot.id);
    assert.ok(later.marker.risk);
    const projected = projectPhaseTwoSlot(matchingSlot.bounds, later.inputTable.geometry, later.viewport);
    for (const name of ['left', 'top', 'width', 'height']) assert.ok(Math.abs(projected[name] - later.marker[name]) <= 2,
      `牌旁標註偏離實際牌框的 ${name}。`);
    assert.equal(completed[0].slotId, later.decision.recommendedSlotId);
    assert.deepEqual(completed[0].bounds, matchingSlot.bounds);
    assert.equal(new Set(completed.map(action => JSON.stringify([action.runId, action.matchId, action.roundId, action.turnId]))).size,
      completed.length, '每輪只能有一次模擬代點。');
    await midgame.locator('#phase2-auto').uncheck();
    await video.evaluate(video => video.pause());
    await midgame.waitForFunction(() => !window.phaseTwo.evidence().session.playing);
    const paused = await readEvidence(midgame);
    assert.equal(paused.session.playing, false);
    const pausedActions = paused.actions.length;
    await midgame.locator('#phase2-history').selectOption({ index: 1 });
    await midgame.locator('#phase2-locate').click();
    await midgame.waitForFunction(sourceTimeMs => {
      const player = document.querySelector('#phase2-video');
      return !player.seeking && Math.abs(player.currentTime * 1000 - sourceTimeMs) < 40;
    }, paused.session.history[0].inputTable.source.timeMs);
    await video.evaluate(video => { video.currentTime = 44; });
    await midgame.waitForFunction(() => !document.querySelector('#phase2-video').seeking);
    assert.equal((await readEvidence(midgame)).actions.length, pausedActions);
    cases.push({ id: 'midgame-mock', covers: ['U3', 'U6', 'U7', 'U9'], ...laterResult, completed, marker: later.marker });

    cases.push(await proveExpiredFrame(context, server.url));

    const policyPage = await context.newPage();
    try {
      const clipUrl = new URL(server.config.videoUrl, server.url).href;
      cases.push(await verifyPolicyInBrowser(policyPage, clipUrl, server.config.mediaId));
    } finally {
      await policyPage.close();
    }

    const samples = (await Promise.all([readEvidence(page), readEvidence(midgame)])).map(({ sampling }) => sampling);
    assert.deepEqual(samples.flatMap(sample => sample.errors), []);
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(unexpectedRequests, []);
    const covered = [...new Set(cases.flatMap(item => item.covers))].sort();
    assert.deepEqual(covered, ['U1', 'U10', 'U2', 'U3', 'U4', 'U5', 'U6', 'U7', 'U8', 'U9']);
    const delays = roundWindows.map(report => report.latencyMs).sort((a, b) => a - b);
    const percentile = fraction => delays[Math.max(0, Math.ceil(delays.length * fraction) - 1)];
    return { passed: true, source: { sha256: server.config.mediaId, frameCount: server.config.frameCount }, nodeTests, covered, cases,
      replay: { events: full.observations, actions: full.actions }, samples, timings: {
      count: delays.length, p50Ms: percentile(0.50), p95Ms: percentile(0.95), maxMs: delays.at(-1),
      shortWindows: roundWindows.filter(report => report.visibleWindowMs < 5000).length,
      missedReferenceWindows: roundWindows.length - delays.length, additionalUnmeasuredWindows: 0,
    }, pageErrors, unexpectedRequests };
  } catch (error) {
    const diagnostics = await Promise.all((context?.pages() ?? []).map(page => page.evaluate(() => {
      const evidence = window.phaseTwo?.evidence();
      return { mediaTime: document.querySelector('video')?.currentTime, sampling: evidence?.sampling,
        decisions: evidence?.session.history?.length, actions: evidence?.actions.length,
        lastDecisions: evidence?.session.history.slice(-8).map(({ decision, inputTable }) => ({
          frameIndex: inputTable.source.frameIndex, hasRecommendation: decision.recommendedSlotId !== null,
          unknownSlots: inputTable.turn.candidateSlots.filter(slot => slot.tile === null).length,
        })),
        status: document.querySelector('#phase2-status')?.textContent ?? document.querySelector('#phase2')?.textContent };
    }).catch(() => null)));
    return { passed: false, cases, nodeTests, pageErrors, unexpectedRequests, diagnostics, error: error.message };
  } finally {
    await browser?.close();
    await server.close();
  }
}

export async function runCli() {
  try {
    const { values } = parseArgs({ options: {
      video: { type: 'string' }, manifest: { type: 'string' }, 'profile-source': { type: 'string' },
      'pdf-dir': { type: 'string' }, profile: { type: 'string' }, browser: { type: 'string' }, output: { type: 'string' },
    } });
    if (!values.video) throw new Error('請指定 --video <mp4>。');
    const report = await acceptPhaseTwo({ ...values, profileSource: values['profile-source'], pdfDirectory: values['pdf-dir'] });
    if (values.output) await writeFile(values.output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    const summary = values.output && report.replay ? { ...report, output: values.output,
      replay: { events: report.replay.events.length, actions: report.replay.actions.length } } : report;
    console.log(JSON.stringify(summary, null, 2));
    if (!report.passed) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

if (isCliEntry(import.meta.url)) await runCli();
