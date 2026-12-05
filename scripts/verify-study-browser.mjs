import { isCliEntry } from '../src/shared/cli-entry.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export async function browserPath(requested = process.env.OPEN_MAHJONG_BROWSER) {
  const installed = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
    .filter(Boolean).flatMap(root => [join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe')]);
  const names = process.platform === 'win32' ? ['chrome.exe', 'msedge.exe', 'chromium.exe']
    : ['chromium', 'chromium-browser', 'google-chrome', 'microsoft-edge'];
  const candidates = requested ? [resolve(requested)] : [...installed,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ...(process.env.PATH ?? '').split(delimiter).filter(Boolean).flatMap(path => names.map(name => join(path, name)))];
  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code)) throw error;
    }
  }
  throw new Error('Chrome or Edge could not be located. Supply its executable with --browser.');
}

export async function until(check, timeoutMs, message) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await delay(50);
  }
  throw new Error(message);
}

export async function connect(url, observe) {
  const socket = new WebSocket(url);
  let next = 0;
  const pending = new Map();
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    if (message.method) observe(message);
    const reply = pending.get(message.id);
    if (reply) {
      pending.delete(message.id);
      clearTimeout(reply.timer);
      if (message.error) reply.reject(new Error(message.error.message));
      else reply.resolve(message.result);
    }
  });
  socket.addEventListener('close', () => {
    for (const reply of pending.values()) {
      clearTimeout(reply.timer);
      reply.reject(new Error('The browser connection closed.'));
    }
    pending.clear();
  });
  try {
    await until(() => {
      if (socket.readyState === WebSocket.CLOSED) throw new Error('Could not connect to the local browser.');
      return socket.readyState === WebSocket.OPEN;
    }, 5000, 'Timed out connecting to the local browser.');
  } catch (error) {
    socket.close();
    throw error;
  }
  return {
    close: () => socket.close(),
    send(method, params = {}, timeout = 10000) {
      const id = ++next;
      return new Promise((resolve, reject) => {
        if (socket.readyState !== WebSocket.OPEN) return reject(new Error('The browser connection is unavailable.'));
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error('Browser command timed out: ' + method));
        }, timeout);
        pending.set(id, { resolve, reject, timer });
        socket.send(JSON.stringify({ method, params, id }));
      });
    },
  };
}

async function checkRoundLinks(rounds, start, total) {
  const player = document.querySelector('#source-video');
  const select = document.querySelector('#round-select');
  const positions = { bottom: '下方', left: '左方', top: '上方', right: '右方' };
  const locators = [];
  const settlements = { roles: 0, deltas: 0, lines: 0 };
  const check = (okay, message) => { if (!okay) throw new Error(message); };
  const pause = () => new Promise(resolve => setTimeout(resolve, 15));
  async function seek(button, source, label, record) {
    check(Number(button.dataset.ms) === source.timeMs, 'Incorrect video locator: ' + label);
    button.click();
    const deadline = performance.now() + 5500;
    while (player.seeking || Math.abs(player.currentTime * 1000 - source.timeMs) > 50) {
      check(performance.now() < deadline, 'The video did not seek: ' + label);
      await pause();
    }
    locators.push({ ...record, timeMs: source.timeMs, frameIndex: source.frameIndex ?? null });
  }
  check(select.options.length === total, 'The round selector disagrees with the review.');
  for (const [offset, round] of rounds.entries()) {
    const index = start + offset;
    select.value = String(index);
    select.dispatchEvent(new Event('change', { bubbles: true }));
    const active = document.querySelectorAll('.round:not([hidden])');
    check(active.length === 1 && active[0].dataset.round === String(index), 'Wrong round panel: ' + round.id);
    const panel = active[0];
    const resultNote = panel.querySelector('[data-result-review]');
    if (round.resultReview) {
      const outcomes = { win: '胡牌', draw: '流局' };
      const { after, reason } = round.resultReview;
      check(resultNote?.querySelector('strong')?.textContent === '人工更正為' + outcomes[after] &&
        resultNote.querySelector('p')?.textContent.includes('原片辨識為' + outcomes[round.outcome]) &&
        resultNote.querySelector('p:last-child')?.textContent === reason &&
        panel.querySelector('.panel-heading .pill')?.textContent === outcomes[after] &&
        select.selectedOptions[0]?.textContent.includes(outcomes[after] + '（人工更正）'),
      'The study did not distinguish the manual result and original observation: ' + round.id);
    } else {
      check(!resultNote, 'Unexpected manual result in the study: ' + round.id);
    }
    const settlement = round.displayedSettlement;
    if (settlement) {
      const { values, roles = [], deltas = [], lineItems = [] } = settlement;
      const actual = [...panel.querySelectorAll('.settlement-records li')].map(row => row.textContent);
      const expected = [
        ...values.map(row => row.label + (row.text ?? '未知')),
        ...roles.map(row => positions[row.position] + row.label),
        ...deltas.map(row => positions[row.position] + ' 增減' + row.text),
        ...lineItems.map(row => (row.label ?? '項目未知') + (row.tai === null ? '台數未知' : row.tai + ' 台')),
      ];
      if (actual.length || roles.length || deltas.length || lineItems.length) {
        check(JSON.stringify(actual) === JSON.stringify(expected), 'Wrong settlement display: ' + round.id);
      }
      settlements.roles += roles.length;
      settlements.deltas += deltas.length;
      settlements.lines += lineItems.length;
    }
    const anchors = [
      ['opening', ['跳至開局'], round.opening?.source], ['ending', ['跳至終局'], round.ending?.source],
      ['reveal', ['跳至終局後亮牌'], round.postResultReveal?.source],
      ['settlement', ['跳至結算畫面', '跳至結算數字'], settlement?.source],
    ];
    for (const [kind, labels, source] of anchors) {
      if (!source) continue;
      const buttons = [...panel.querySelectorAll('button[data-ms]')].filter(button => labels.includes(button.dataset.label));
      const label = round.id + ' ' + kind;
      check(buttons.length === 1, 'Missing or duplicated video locator: ' + label);
      await seek(buttons[0], source, label, { round: round.id, kind });
    }
    const timeline = round.snapshotTimeline;
    if (timeline?.length) {
      const details = panel.querySelector('[data-snapshot-timeline]');
      check(details, 'Missing snapshot timeline: ' + round.id);
      const rawLink = details.querySelector('a[data-raw-snapshots]');
      check(rawLink?.getAttribute('href') === 'video-snapshots.json', 'Missing link to the full snapshot export: ' + round.id);
      const data = JSON.parse(details.querySelector('[data-timeline-data]').textContent);
      check(data.snapshotCount === timeline.snapshotCount && data.entries.length === timeline.length &&
        data.firstSequence === timeline.firstSequence && data.lastSequence === timeline.lastSequence,
      'Snapshot counts disagree with the review: ' + round.id);
      check(data.entries.every((entry, i) => i === 0 || (entry.sequence > data.entries[i - 1].sequence &&
        entry.source.timeMs >= data.entries[i - 1].source.timeMs)), 'Snapshot timeline is unordered: ' + round.id);
      details.open = true;
      const pages = details.querySelector('[data-timeline-page]');
      const deadline = performance.now() + 2000;
      while (!pages.options.length) {
        check(performance.now() < deadline, 'Snapshot timeline controls did not load: ' + round.id);
        await pause();
      }
      if (pages.options.length > 1) {
        details.querySelector('[data-timeline-next]').click();
        check(pages.value === '1', 'The next snapshot page did not open: ' + round.id);
        details.querySelector('[data-timeline-previous]').click();
        check(pages.value === '0', 'The first snapshot page did not reopen: ' + round.id);
      }
      for (const { offset, sequence, source } of timeline.anchors) {
        const dataEntry = data.entries[offset];
        check(dataEntry.sequence === sequence && dataEntry.source.timeMs === source.timeMs &&
          dataEntry.source.frameIndex === source.frameIndex, 'Timeline anchor disagrees with the review: ' + round.id);
        pages.value = String(Math.floor(offset / 12));
        pages.dispatchEvent(new Event('change', { bubbles: true }));
        const rows = details.querySelectorAll('[data-timeline-entry]');
        check(rows.length <= 12, 'Too many snapshot rows mounted: ' + round.id);
        const button = details.querySelector('button[data-sequence="' + sequence + '"]');
        check(button && (button.dataset.frame ?? '') === (source.frameIndex == null ? '' : String(source.frameIndex)),
          'Wrong snapshot frame: ' + round.id);
        await seek(button, source, round.id + ' snapshot ' + sequence, { round: round.id, kind: 'snapshot', sequence });
      }
      details.querySelector('[data-timeline-current]').click();
      const expectedOffset = Math.max(0, data.entries.findLastIndex(entry => entry.source.timeMs <= player.currentTime * 1000 + 0.002));
      check(Number(pages.value) === Math.floor(expectedOffset / 12), 'Current-time snapshot navigation failed: ' + round.id);
      details.open = false;
    }
  }
  return { locators, settlements };
}

function roundFixture({ id, outcome, resultReview, opening, ending, postResultReveal, displayedSettlement, snapshotTimeline }) {
  const entries = snapshotTimeline?.entries ?? [];
  const anchors = [...new Set([0, Math.floor(entries.length / 2), entries.length - 1])]
    .filter(offset => entries[offset]).map(offset => ({ offset, sequence: entries[offset].sequence, source: entries[offset].source }));
  return { id, outcome, resultReview, opening, ending, postResultReveal: postResultReveal && { source: postResultReveal.source }, displayedSettlement,
    snapshotTimeline: { ...snapshotTimeline, entries: undefined, length: entries.length, anchors } };
}

export async function verifyStudyBrowser(bundle, { browser, output } = {}) {
  const directory = resolve(bundle);
  const names = ['study.html', 'review.json', 'practice.json'];
  const [files, executable] = await Promise.all([
    Promise.all(names.map(name => readFile(join(directory, name)))), browserPath(browser),
  ]);
  const [, review, practice] = files.map((file, i) => i === 0 ? null : JSON.parse(file));
  const pageUrl = pathToFileURL(await realpath(join(directory, names[0]))).href;
  const digest = bytes => createHash('sha256').update(bytes).digest('hex');
  const checkedFiles = Object.fromEntries(names.map((name, i) => [name, digest(files[i])]));
  const temporary = await realpath(tmpdir());
  const profile = await mkdtemp(join(temporary, 'open-mahjong-browser-'));
  assert.equal(dirname(await realpath(profile)), temporary, 'Unexpected temporary browser profile directory.');
  const child = spawn(executable, ['--headless=new', '--disable-background-networking', '--disable-extensions',
    '--disable-sync', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0',
    '--user-data-dir=' + profile, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let processError;
  const exited = new Promise(resolve => {
    child.once('exit', () => resolve(true));
    child.once('error', error => { processError = error; resolve(true); });
  });
  let session;
  const errors = [], remoteRequests = [];
  const viewport = { width: 390, height: 827 };
  try {
    const endpoint = await until(async () => {
      if (processError) throw processError;
      if (child.exitCode !== null) throw new Error('The headless browser exited before startup.');
      const portFile = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      const port = Number(portFile?.split(/\r?\n/u)[0]);
      if (!Number.isSafeInteger(port) || port < 1 || port > 65535) return null;
      const response = await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(1200) });
      const tab = (await response.json()).find(tab => tab.type === 'page');
      return tab?.webSocketDebuggerUrl;
    }, 12000, 'The dedicated headless browser did not start.');
    const selected = new URL(endpoint);
    assert(selected.protocol === 'ws:' && selected.hostname === '127.0.0.1', 'Expected a local browser endpoint.');
    session = await connect(endpoint, ({ method, params }) => {
      if (method === 'Runtime.exceptionThrown') errors.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
      if (method === 'Network.requestWillBeSent' && /^https?:/iu.test(params.request.url)) remoteRequests.push(params.request.url);
    });
    const { send } = session;
    const evaluate = async (expression, timeout, userGesture = false) => {
      const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture }, timeout);
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      return result.result.value;
    };
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Network.enable');
    await send('Network.setBlockedURLs', { urls: ['http://*', 'https://*'] });
    await send('Emulation.setDeviceMetricsOverride', { ...viewport, deviceScaleFactor: 1, mobile: false });
    await send('Page.bringToFront');
    const navigation = await send('Page.navigate', { url: pageUrl });
    assert(!navigation.errorText, navigation.errorText);
    await until(() => evaluate('Number.isFinite(document.querySelector("video")?.duration)'), 12000,
      'The original local video did not load in the study page.');
    const playable = await evaluate(`(async () => {
      const video = document.querySelector('#source-video');
      video.muted = true;
      try {
        await video.play();
        const deadline = performance.now() + 5000;
        while (video.currentTime <= 0 && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
        return video.currentTime > 0 && !video.error;
      } finally { video.pause(); }
    })()`, 8000, true);
    assert(playable, 'The original local video did not advance during playback.');
    const rounds = review.rounds.map(roundFixture);
    const roundProof = { locators: [], settlements: { roles: 0, deltas: 0, lines: 0 } };
    for (let offset = 0; offset < rounds.length; offset += 8) {
      const expected = JSON.stringify(rounds.slice(offset, offset + 8));
      const partial = await evaluate(`(${checkRoundLinks})(${expected},${offset},${rounds.length})`, 55000);
      roundProof.locators.push(...partial.locators);
      for (const key of Object.keys(roundProof.settlements)) roundProof.settlements[key] += partial.settlements[key];
    }
    const sets = [
      ['.practice-grid .practice-choices:not([data-source-exercise] .practice-choices)', practice.exercises.map(exercise => exercise.answer.status)],
      ['.source-practice [data-source-exercise] .practice-choices', (practice.sourceExercises ?? []).map(exercise => exercise.answer.kind)],
    ];
    for (const [selector, expected] of sets) {
      const groups = `document.querySelectorAll(${JSON.stringify(selector)})`;
      const answers = await evaluate(`[...${groups}].map(group => group.dataset.answer)`);
      assert.deepEqual(answers, expected, 'The practice answers disagree with their source: ' + selector);
      for (const [index, answer] of answers.entries()) {
        for (const correct of [false, true]) {
          const group = `${groups}[${index}]`;
          assert.equal(await evaluate(`(() => {const group = ${group}; const button = [...group.querySelectorAll('button')]
            .find(button => (button.dataset.choice === ${JSON.stringify(answer)}) === ${correct});
            button.focus(); return document.activeElement === button;})()`), true);
          const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
          await send('Input.dispatchKeyEvent', { ...enter, type: 'keyDown', text: '\r', unmodifiedText: '\r' });
          await send('Input.dispatchKeyEvent', { ...enter, type: 'keyUp' });
          assert.equal(await evaluate(`${group}.nextElementSibling.dataset.correct`), String(correct), 'Wrong keyboard feedback.');
        }
      }
    }
    for (const [i, exercise] of (practice.sourceExercises ?? []).entries()) {
      const card = `document.querySelectorAll('.source-practice [data-source-exercise]')[${i}]`;
      const timeMs = exercise.source.timeMs;
      const { frameIndex } = exercise.source;
      const roundId = JSON.stringify(exercise.roundId);
      assert.equal(await evaluate(`(() => {const card = ${card};
        const button = card?.querySelector('button[data-ms]');
        if (card?.dataset.sourceRound !== ${roundId} || !button || Number(button.dataset.ms) !== ${timeMs} ||
          (button.hasAttribute('data-frame') ? Number(button.dataset.frame) : null) !== ${JSON.stringify(frameIndex ?? null)}) return false;
        button.click();
        const active = document.querySelectorAll('.round:not([hidden])');
        return active.length === 1 && active[0].dataset.roundId === ${roundId};
      })()`), true, 'Wrong source exercise locator or selected round: ' + exercise.id);
      await until(() => evaluate(`(() => {const player = document.querySelector('#source-video');
        return !player.seeking && Math.abs(player.currentTime * 1000 - ${timeMs}) <= 50;})()`), 5500,
      'The exercise did not seek to the video: ' + exercise.id);
      roundProof.locators.push({ round: exercise.roundId, kind: 'source-exercise', timeMs, frameIndex });
    }
    const viewportFits = await evaluate('document.documentElement.scrollWidth <= innerWidth');
    assert(viewportFits, 'The study page overflows a narrow viewport.');
    assert.deepEqual(errors, [], 'The study page raised browser exceptions.');
    assert.deepEqual(remoteRequests, [], 'The offline study page requested remote content.');
    for (const [name, expected] of Object.entries(checkedFiles)) {
      assert.equal(digest(await readFile(join(directory, name))), expected, 'Input changed during browser verification: ' + name);
    }
    const report = { passed: true, rounds: review.rounds.length, ...roundProof, exercises: practice.exercises.length,
      sourceExercises: practice.sourceExercises?.length ?? 0,
      checkedFiles, playable, viewport, viewportFits, pageErrors: errors, remoteRequests };
    if (output) await writeFile(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    return report;
  } finally {
    if (session) {
      await session.send('Browser.close', {}, 2000).catch(() => {});
      session.close();
    }
    if (!await Promise.race([exited, delay(2000, false)])) {
      child.kill();
      await Promise.race([exited, delay(2000)]);
    }
    await rm(profile, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 });
  }
}

export async function runCli() {
  const { positionals, values } = parseArgs({ allowPositionals: true,
    options: { browser: { type: 'string' }, output: { type: 'string' } } });
  try {
    if (positionals.length !== 1) throw new Error('Usage: node scripts/verify-study-browser.mjs <study-dir> [--browser <executable>] [--output <report.json>]');
    const result = await verifyStudyBrowser(positionals[0], values);
    console.log(JSON.stringify({ ...result, locators: result.locators.length }));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

if (isCliEntry(import.meta.url)) await runCli();
