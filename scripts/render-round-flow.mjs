import { isCliEntry } from '../src/shared/cli-entry.mjs';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { formatFlow, flowCategories } from '../src/phase1/round-flow-events.mjs';

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

function localUrl(from, to) {
  const file = relative(from, to);
  if (!file || isAbsolute(file)) throw new Error('Keep the player, event JSON and clip on the same drive.');
  return file.split(sep).map(encodeURIComponent).join('/');
}

async function sha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export async function renderRoundFlow({ input, video, output }) {
  const [inputFile, videoFile] = await Promise.all([realpath(input), realpath(video)]);
  const [json, style, player] = await Promise.all([
    readFile(inputFile, 'utf8'),
    readFile(new URL('../web/replay/round-flow-player.css', import.meta.url), 'utf8'),
    readFile(new URL('../web/replay/round-flow-player.js', import.meta.url), 'utf8'),
  ]);
  const document = JSON.parse(json);
  if (document.schemaVersion !== 1 || document.source?.kind !== 'video' ||
    !/^[a-f0-9]{64}$/u.test(document.source.sha256) || await sha256(videoFile) !== document.source.sha256) {
    throw new Error('The selected clip does not match the event stream.');
  }
  if (!Array.isArray(document.events) || document.events.length === 0) {
    throw new Error('The event stream must contain at least one event.');
  }
  const events = formatFlow(document);
  const sequences = new Set();
  for (const event of events) {
    if (!Number.isSafeInteger(event.sequence) || event.sequence < 0 || sequences.has(event.sequence) ||
      !Number.isFinite(event.timeMs) || event.timeMs < 0 ||
      [event.frameIndex, event.originalFrameIndex].some(frame => frame != null && (!Number.isSafeInteger(frame) || frame < 0)) ||
      (event.originalTimeMs != null && (!Number.isFinite(event.originalTimeMs) || event.originalTimeMs < 0))) {
      throw new Error('The event stream contains an invalid source locator or duplicate sequence.');
    }
    sequences.add(event.sequence);
  }
  const marks = {
    'round-start': '開局', 'observation-gap-start': '辨識缺口', 'round-end': '終局', 'post-result-settlement': '結算',
  };
  const anchors = Object.entries(marks).flatMap(([type, label]) => {
    const event = document.events.find(item => item.type === type);
    return event ? [{ label, sequence: event.sequence }] : [];
  });
  const roundLabel = /^round-(\d+)$/u.exec(document.round?.id)?.[1];
  const title = roundLabel ? '第 ' + roundLabel + ' 局事件回放' : '牌局事件回放';
  const data = JSON.stringify({ events, categories: flowCategories, anchors }).replaceAll('<', '\\u003c');
  const target = resolve(output);
  await mkdir(dirname(target), { recursive: true });
  const base = await realpath(dirname(target));

  const page = `<!doctype html>
<html lang="zh-Hant-TW">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; media-src file: 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <title>${escapeHtml(title)}</title>
  <style>${style}</style>
</head>
<body>
  <main class="wrap">
    <header class="page-heading">
      <h1>${escapeHtml(title)}</h1>
      <a href="${escapeHtml(localUrl(base, inputFile))}" download>事件 JSON <span aria-hidden="true">↓</span></a>
    </header>
    <div class="workspace">
      <section class="media-column" aria-label="影片與時間軸">
        <div class="player">
          <video id="review-video" src="${escapeHtml(localUrl(base, videoFile))}" preload="auto" playsinline></video>
          <p id="media-error" role="status" hidden>影片無法載入。請確認回放頁與短片的相對位置。</p>
          <div class="playback">
            <div class="control-bar">
              <button id="play" type="button" disabled>播放</button>
              <output id="clock" aria-label="影片時間"><b>00:00.000</b> <span>/</span> 00:00.000</output>
              <button id="mute" type="button" aria-pressed="false">靜音</button>
            </div>
            <div class="timeline" aria-label="事件時間軸">
              <div id="timeline-marks" aria-hidden="true"></div>
              <input id="timeline" aria-label="跳轉影片時間" type="range" min="0" max="1" step="0.001" value="0" disabled>
            </div>
            <div id="quick-anchors" class="quick-anchors" aria-label="關鍵節點"></div>
          </div>
        </div>
        <section id="event-detail" class="event-detail" aria-label="目前事件">
          <h2>目前事件</h2>
          <p>播放影片，或選取一筆事件查看原畫面。</p>
        </section>
      </section>
      <section class="events-panel" aria-labelledby="events-heading">
        <header class="events-heading">
          <div class="events-title"><h2 id="events-heading">完整事件流</h2><span id="event-total"></span></div>
          <div class="list-tools">
            <label class="filter-label">事件類型 <select id="event-filter"><option value="all">全部</option></select></label>
            <label class="follow-label"><input id="follow" type="checkbox" checked> 跟隨播放</label>
          </div>
        </header>
        <ol id="event-list" class="event-list" aria-label="依影片時間排序的事件"></ol>
      </section>
    </div>
  </main>
  <script id="flow-data" type="application/json">${data}</script>
  <script>${player}</script>
</body>
</html>`;

  await writeFile(target, page, { flag: 'wx' });
  return { output: target, events: events.length };
}

export async function runCli() {
  const [input, video, output, ...extra] = process.argv.slice(2);
  if (!input || !video || !output || extra.length) {
    console.error('Usage: node scripts/render-round-flow.mjs <events.json> <clip.mp4> <new-player.html>');
    process.exitCode = 1;
  } else {
    renderRoundFlow({ input, video, output }).then(report => console.log(JSON.stringify(report))).catch(error => {
      console.error(error.message);
      process.exitCode = 1;
    });
  }
}

if (isCliEntry(import.meta.url)) await runCli();
