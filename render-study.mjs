import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const topics = {
  sequence: '順子', triplet: '刻子與碰牌', kong: '槓子', 'normal-win': '一般胡牌牌型', draw: '流局',
};
const positions = { bottom: '下方', left: '左方', top: '上方', right: '右方' };
const outcomes = { win: '胡牌', draw: '流局', unknown: '結果未知' };
const groups = { chi: '順子', pon: '刻子', kong: '槓子', pair: '將眼' };
const proofs = {
  'discard-animation': '捨牌動畫',
  'visible-discard': '可見的捨牌',
  'recorded-opening': '快照標記開局',
  'self-draw-overlay': '自摸畫面',
  'win-overlay': '胡牌畫面',
  'discard-win-overlay': '胡牌畫面',
  'winner-badge': '結算胡牌徽章',
  'draw-overlay': '流局畫面',
  'observed-outcome': '可見的結果',
};
const answerReasons = {
  'normal-shape': '可以組成五組面子和一對將。',
  'no-normal-shape': '無法組成五組面子和一對將。字牌可成刻，不能用東南西等連起來當順子。',
  'unknown-tiles-or-melds': '有牌面或副露未知，無法確定整組牌型。',
};

function escape(value) {
  return String(value ?? '').replace(/[&<>"']/g, character =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

function tileName(value) {
  const number = /^([1-9])([mps])$/.exec(value);
  if (number) return '一二三四五六七八九'[Number(number[1]) - 1] +
    { m: '萬', p: '筒', s: '索' }[number[2]];
  return ({ E: '東', S: '南', W: '西', N: '北', C: '中', F: '發', P: '白' })[value] ?? '未知';
}

function tiles(values) {
  return '<span class="tiles">' + values.map(value =>
    '<span class="tile">' + escape(tileName(value)) + '</span>').join('') + '</span>';
}

function timeLabel(source) {
  const ms = Math.floor(source.timeMs);
  const seconds = Math.floor(ms / 1000);
  const pad = (number, length = 2) => String(number).padStart(length, '0');
  return pad(Math.floor(seconds / 3600)) + ':' + pad(Math.floor(seconds / 60) % 60) + ':' +
    pad(seconds % 60) + '.' + pad(ms % 1000, 3);
}

function seekButton(label, source) {
  if (!Number.isFinite(source?.timeMs) || source.timeMs < 0) return '<span class="muted">時間未知</span>';
  const timestamp = timeLabel(source);
  const knownFrame = Number.isSafeInteger(source.frameIndex) && source.frameIndex >= 0;
  const frame = knownFrame ? ' · 影格 ' + source.frameIndex : '';
  return '<button type="button" class="seek" data-ms="' + source.timeMs + '" data-time="' + timestamp +
    (knownFrame ? '" data-frame="' + source.frameIndex : '') +
    '" data-label="' + escape(label) + '">' + escape(label) + ' <span>' + timestamp + '</span></button>' +
    '<span class="sr-only">' + frame + '</span>';
}

function topicList(lessons) {
  return lessons.map(lesson =>
    '<article class="lesson"><h3>' + escape(topics[lesson.id] ?? lesson.id) + '</h3><p>' + escape(lesson.text) +
    '</p><small>' + escape(lesson.source) + '</small></article>').join('');
}

function timelinePanel(timeline, rawSnapshotsUrl) {
  if (!Array.isArray(timeline?.entries) || !timeline.entries.length) return '';
  let priorSequence = -1;
  let priorTime = -1;
  for (const entry of timeline.entries) {
    const timeMs = entry?.source?.timeMs;
    if (!Number.isSafeInteger(entry?.sequence) || entry.sequence <= priorSequence || !Number.isFinite(timeMs) ||
        timeMs < 0 || timeMs < priorTime || !Array.isArray(entry.changes) ||
        !entry.changes.length || !entry.changes.every(change => typeof change === 'string')) {
      throw new Error('Timeline entries must have increasing source locators and text changes.');
    }
    priorSequence = entry.sequence;
    priorTime = timeMs;
  }
  const data = JSON.stringify(timeline).replaceAll('<', '\\u003c');
  const rawLink = rawSnapshotsUrl ? '<a data-raw-snapshots href="' + escape(rawSnapshotsUrl) + '">完整快照 JSON</a>' : '';
  return '<details class="snapshot-timeline" data-snapshot-timeline>' +
    '<summary>快照時間軸<span class="count">' + timeline.entries.length + ' 筆變化</span></summary>' +
    '<p class="muted small">依原影片時間列出辨識到的變化。此局保存 ' +
    escape(timeline.snapshotCount) + ' 份快照。' + rawLink + '</p>' +
    '<div class="timeline-controls" role="group" aria-label="快照時間軸導覽">' +
    '<button type="button" class="seek" data-timeline-previous>上一頁</button>' +
    '<select data-timeline-page aria-label="快照時間軸頁碼"></select>' +
    '<button type="button" class="seek" data-timeline-next>下一頁</button>' +
    '<button type="button" class="seek" data-timeline-current>依目前影片時間定位</button></div>' +
    '<p class="muted small" data-timeline-status role="status"></p>' +
    '<ol class="timeline-entries" data-timeline-list aria-label="快照變化"></ol>' +
    '<script type="application/json" data-timeline-data>' + data + '</script></details>';
}

function roundPanel(round, index, lessons, rawSnapshotsUrl) {
  const { opening, ending, handShape, visibleGroupExamples: examples, resultReview } = round;
  const result = resultReview?.after ?? round.outcome;
  const lesson = lessons.find(item => item.id === round.topic);
  const openingDescription = opening ? [proofs[opening.proof] ?? '開局證據', positions[opening.position],
    opening.tile ? tileName(opening.tile) : null].filter(Boolean).join(' · ') : '未確認首張捨牌';
  const endingDescription = ending ? proofs[ending.proof] ?? '可見的終局畫面' : '未確認終局';
  const reviewedResult = resultReview
    ? '<div class="rule-note" data-result-review><p><strong>人工更正為' + escape(outcomes[result] ?? '未知') +
      '</strong> · 原片辨識為' + escape(outcomes[round.outcome] ?? '未知') + '</p><p>' +
      escape(resultReview.reason) + '</p></div>' : '';
  const uncertainty = ending?.proof === 'winner-badge'
    ? '<div class="rule-note"><p>終局由結算畫面確認。胡牌動畫的起點未定位。</p>' +
      (ending.priorTable ? seekButton('跳至最後一次辨識到牌桌', ending.priorTable) : '') + '</div>'
    : '';
  const exampleList = examples.map(example =>
    '<li><div><strong>' + escape(positions[example.position] ?? '位置未知') + ' · ' +
    escape(groups[example.type] ?? '牌組') + '</strong>' + tiles(example.tiles) + '</div>' +
    seekButton('跳至牌組', example.firstObserved) + '</li>').join('');
  const afterResult = round.postResultReveal;
  const revealSection = afterResult
    ? '<h4>終局後的亮牌畫面</h4><p class="muted small">只顯示片中出現的牌面。讀不清楚的位置會保留未知。</p>' +
      '<ul class="examples">' + afterResult.seats.map(seat =>
        '<li><div><strong>' + escape(positions[seat.position] ?? '位置未知') + '</strong>' +
        seat.rows.map(row => tiles(row.faces.map(face => face.tile))).join('') +
        (seat.unresolvedSpans?.length
          ? '<p class="muted small">另有 ' + seat.unresolvedSpans.length + ' 處牌面區域無法確認。</p>' : '') +
        '</div></li>').join('') +
      '</ul>' + seekButton('跳至終局後亮牌', afterResult.source)
    : '';
  const faces = round.partialFaceExamples ?? [];
  const partialSection = faces.length
    ? '<h4>部分可見牌面</h4><p class="muted small">這些畫面可看見牌面。完整組別與是否有疊牌仍待核對。</p>' +
      '<ul class="examples">' + faces.map(example =>
        '<li><div><strong>' + escape(positions[example.position] ?? '位置未知') +
        '</strong>' + tiles(example.faces) + '</div>' + seekButton('跳至牌面', example.source) + '</li>').join('') + '</ul>'
    : '';
  const promptExamples = round.visiblePromptExamples ?? [];
  const promptList = promptExamples.map(example =>
    '<li><strong>' + escape(example.labels.join('、')) + '</strong>' +
    seekButton('跳至畫面提示', example.source) + '</li>').join('');
  const promptSection = promptList
    ? '<h4>畫面出現的操作提示</h4><ul class="examples">' + promptList + '</ul>' : '';
  const settlement = round.displayedSettlement;
  const settlementSection = settlement
    ? '<h4>原片結算</h4><ul class="examples settlement-records">' + settlement.values.map(field =>
      '<li><strong>' + escape(field.label) + '</strong><span>' + escape(field.text ?? '未知') + '</span></li>').join('') +
      (settlement.roles ?? []).map(role => '<li><strong>' + escape(positions[role.position] ?? role.position) +
        '</strong><span>' + escape(role.label) + '</span></li>').join('') +
      (settlement.deltas ?? []).map(delta => '<li><strong>' + escape(positions[delta.position] ?? delta.position) +
        ' 增減</strong><span>' + escape(delta.text) + '</span></li>').join('') +
      (settlement.lineItems ?? []).map(item => '<li><strong>' + escape(item.label ?? '項目未知') +
        '</strong><span>' + escape(item.tai === null ? '台數未知' : item.tai + ' 台') + '</span></li>').join('') +
      '</ul>' + seekButton('跳至結算畫面', settlement.source)
    : '';
  return '<section class="round" data-round="' + index + '"' + (index ? ' hidden' : '') +
    ' data-round-id="' + escape(round.id) + '" aria-labelledby="round-' + index + '-title">' +
    '<div class="panel-heading"><h3 id="round-' + index + '-title">第 ' + (index + 1) + ' 局</h3>' +
    '<span class="pill ' + (result === 'draw' ? 'draw' : '') + '">' + escape(outcomes[result] ?? '未知') +
    '</span>' + (round.status === 'partial' ? '<span class="pill draw">起訖不完整</span>' : '') + '</div>' +
    '<div class="anchors"><div><strong>開局</strong><p>' + escape(openingDescription) +
    '</p>' + seekButton('跳至開局', opening?.source) + '</div><div><strong>終局</strong><p>' +
    escape((resultReview ? '原片辨識 · ' : '') + endingDescription) + '</p>' + seekButton('跳至終局', ending?.source) + '</div></div>' +
    reviewedResult +
    timelinePanel(round.snapshotTimeline, rawSnapshotsUrl) +
    '<h4>可見牌組<span class="count">' + examples.length + '</span></h4>' +
    (exampleList ? '<ul class="examples">' + exampleList + '</ul>' : '<p class="muted">本局沒有可確認的牌組範例。</p>') +
    partialSection + promptSection + uncertainty + settlementSection + revealSection +
    (lesson ? '<div class="rule-note"><strong>' + escape(topics[lesson.id]) + '</strong><p>' +
      escape(lesson.text) + '</p><small>' + escape(lesson.source) + '</small></div>' : '') +
    (handShape?.reason ? '<p class="muted small">' + escape(handShape.reason) + '</p>' : '') + '</section>';
}

function practiceChoices(answer, labels) {
  const buttons = Object.entries(labels).map(([status, label]) =>
    '<button type="button" data-choice="' + escape(status) + '" aria-pressed="false">' +
      escape(label) + '</button>').join('');
  return '<div class="practice-choices" role="group" aria-label="選擇判斷" data-answer="' +
    escape(answer.status) + '">' + buttons + '</div><p class="practice-feedback small" role="status"></p>';
}

function sourcePracticeCard(exercise) {
  const { id, roundId, title, position, source } = exercise;
  const labels = Object.fromEntries(exercise.choices.map(item => [item.kind, item.label]));
  const answer = exercise.answer;
  return '<article class="exercise" data-source-exercise="' + escape(id) + '" data-source-round="' + escape(roundId) + '">' +
    '<h3>' + escape(title) + '</h3><p class="muted small">' + escape(positions[position]) + '可見牌組</p>' +
    tiles(exercise.tiles) + '<p class="source-practice-seek">' + seekButton('看原影片', source) + '</p>' +
    practiceChoices({ status: answer.kind }, labels) +
    '<details><summary>查看解答</summary><div class="answer"><strong>' + escape(labels[answer.kind]) +
    '</strong><p>' + escape(answer.explanation) + '</p><small>華人麻將競技聯盟 · 基本牌組</small></div></details></article>';
}
function practiceCard(exercise, index) {
  if (exercise.call) {
    const { title, call, answer } = exercise;
    const labels = { valid: '符合基本條件', invalid: '不符合基本條件', unknown: '證據不足' };
    const declared = call.priorPon ? '<p class="muted small">原有的碰</p>' + tiles(call.priorPon) : '';
    const discarded = call.discardedTile ? '<p class="muted small">捨牌 ' +
      escape(positions[call.discardedBy] ?? '') + '</p>' + tiles([call.discardedTile]) : '';
    return '<article class="exercise"><span class="exercise-index">練習 ' + (index + 1) +
      '</span><h3>' + escape(title) + '</h3><p class="muted small">選用的手牌</p>' +
      tiles(call.handTiles) + declared + discarded + practiceChoices(answer, labels) +
      '<details><summary>查看解答</summary><div class="answer"><strong>' +
      escape(labels[answer.status] ?? '結果未知') + '</strong><p>' + escape(answer.explanation) +
      '</p></div></details></article>';
  }
  const labels = { valid: '符合一般牌型', invalid: '不符合一般牌型', unknown: '無法確認' };
  const groupList = values => '<ul class="tile-groups">' + values.map(group =>
    '<li><span>' + escape(groups[group.type] ?? '牌組') + '</span>' + tiles(group.tiles) + '</li>').join('') + '</ul>';
  return '<article class="exercise"><span class="exercise-index">練習 ' + (index + 1) + '</span><h3>' +
    escape(exercise.title) + '</h3><p class="muted small">手牌</p>' + tiles(exercise.concealed) +
    (exercise.melds.length ? '<p class="muted small">已副露</p>' + groupList(exercise.melds) : '') +
    practiceChoices(exercise.answer, labels) +
    '<details><summary>查看解答</summary><div class="answer"><strong>' +
    escape(labels[exercise.answer.status] ?? '結果未知') + '</strong><p>' +
    escape(answerReasons[exercise.answer.reason] ?? '請參照這題列出的牌組。') + '</p>' +
    (exercise.answer.groups?.length ? groupList(exercise.answer.groups) : '') + '</div></details></article>';
}

const styles = `
  :root{color-scheme:light;--paper:#f6f5ef;--white:#fffefa;--ink:#172824;--muted:#4d655c;
    --accent:#176951;--light:#e2f0e8;--line:#d4dfd5;--amber:#f6e8cb;--amber-ink:#5f3f0c}
  *{box-sizing:border-box}
  [hidden]{display:none!important}
  body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.65 system-ui,"Microsoft JhengHei",sans-serif}
  header{color:#fafff6;background:#14362e;border-bottom:4px solid #93bf7e}
  .wrap{width:min(100% - 2.5rem,1200px);margin:0 auto}
  .top{display:flex;align-items:center;justify-content:space-between;gap:1.25rem;padding:1.4rem 0}
  header h1{margin:0;font-size:clamp(1.6rem,4vw,2.3rem);letter-spacing:.025em}
  header p{margin:.1rem 0 0;color:#dcecdc}
  nav{display:flex;gap:.65rem;flex-wrap:wrap}
  nav a{color:inherit;border:1px solid #7da998;text-decoration:none;border-radius:6px;padding:.3rem .75rem;font-weight:600;white-space:nowrap}
  nav a:hover{background:#285144}
  main{padding:2.25rem 0 3rem}
  .section-title{display:flex;align-items:center;gap:.7rem;flex-wrap:wrap;margin-bottom:1rem}
  h2,h3,h4,p{margin:0}
  h2{font-size:clamp(1.35rem,3vw,1.75rem)}
  h3{font-size:1.16rem;line-height:1.5}
  h4{font-size:1rem}
  #review,#practice{scroll-margin-top:1rem}
  .review-grid{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);gap:1.25rem;align-items:start}
  .player,.workspace,.exercise,.lesson{background:var(--white);border:1px solid var(--line);border-radius:12px;min-width:0}
  .player{overflow:hidden;position:sticky;top:1rem}
  video{display:block;width:100%;aspect-ratio:1150/720;background:#101a15}
  .player-footer{padding:.7rem 1rem}
  .muted,small{color:var(--muted)}
  .small,small{font-size:.84rem}
  .file-label{overflow-wrap:anywhere;margin-top:.25rem}
  .player-status{min-height:1.7em}
  .error{background:#f9e1d9;color:#652612;margin-top:.65rem;padding:.6rem;border-radius:5px}
  .workspace{padding:1rem}
  label{display:block;font-weight:700;margin-bottom:.4rem}
  select{width:100%;font:inherit;color:var(--ink);background:var(--white);border:1px solid #6f8e7f;
    border-radius:7px;padding:.45rem .65rem;min-height:44px}
  .round{margin-top:1rem;border-top:1px solid var(--line);padding-top:1rem}
  .panel-heading{display:flex;gap:.5rem;align-items:center;flex-wrap:wrap}
  .pill,.count{display:inline-block;border-radius:20px;padding:.08rem .56rem;background:var(--light);color:#13533e;font-size:.84rem;font-weight:700}
  .pill.draw{background:var(--amber);color:var(--amber-ink)}
  .count{margin-left:.44rem}
  .anchors{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.6rem;margin:1rem 0}
  .anchors>div{border:1px solid var(--line);border-radius:7px;padding:.55rem .65rem}
  .anchors p{color:var(--muted);font-size:.86rem;margin:.1rem 0 .35rem}
  button{font:inherit;cursor:pointer}
  .seek{color:#105a44;background:#f0f6ed;border:1px solid #a5bdac;border-radius:6px;
    padding:.22rem .5rem;font-size:.85rem;font-weight:650;min-height:36px;text-align:left}
  .seek:hover{background:var(--light)}
  .seek span{font-variant-numeric:tabular-nums;white-space:nowrap}
  .examples,.tile-groups{padding:0;margin:.55rem 0 0;list-style:none}
  .examples li{display:flex;justify-content:space-between;align-items:center;gap:.55rem;flex-wrap:wrap;border-top:1px solid var(--line);padding:.55rem 0}
  .examples li>div,.tile-groups li{display:flex;align-items:center;gap:.45rem;flex-wrap:wrap}
  .tiles{display:inline-flex;flex-wrap:wrap;gap:.22rem;vertical-align:middle}
  .tile{display:inline-flex;align-items:center;justify-content:center;min-width:2em;min-height:2em;
    padding:0 .22em;background:#fffdf3;color:#273d34;border:1px solid #bdcdbb;border-bottom:3px solid #a0ba92;
    border-radius:4px;font-size:.88rem;font-weight:700;white-space:nowrap}
  .rule-note{margin:.9rem 0 .6rem;padding:.6rem .75rem;border-left:3px solid #609674;background:#eff5eb}
  .rule-note p{margin-top:.15rem}
  .review-note{margin:.65rem 0 0}
  .snapshot-timeline{margin:.25rem 0 1rem;border-bottom:1px solid var(--line)}
  .snapshot-timeline a{margin-left:.5rem;color:var(--accent)}
  .timeline-controls{display:flex;align-items:center;flex-wrap:wrap;gap:.35rem;margin:.6rem 0 .3rem}
  .timeline-controls select{width:auto;min-height:36px;padding:.16rem .35rem;font-size:.86rem}
  .timeline-controls button:disabled{opacity:.52;cursor:default}
  .timeline-entries{list-style:none;padding:0;margin:.45rem 0 0}
  .timeline-entries>li{border-top:1px solid var(--line);padding:.48rem 0;overflow-wrap:anywhere}
  .timeline-entry-header{display:flex;align-items:baseline;gap:.4rem;flex-wrap:wrap}
  .timeline-changes{margin:.25rem 0 0;padding-left:1.2rem;font-size:.88rem}
  #practice{margin-top:2.4rem}
  .lesson-grid,.practice-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,245px),1fr));gap:.8rem;margin:.75rem 0 1.15rem}
  .lesson,.exercise{padding:.9rem}
  .lesson p{margin:.2rem 0 .3rem}
  .exercise-index{color:var(--accent);font-size:.84rem;font-weight:700}
  .exercise h3{margin:.13rem 0 .5rem}
  .exercise>.small{margin:.45rem 0 .25rem}
  .source-practice{margin:1.2rem 0}
  .source-practice-seek{margin-top:.55rem}
  .practice-choices{display:flex;flex-wrap:wrap;gap:.32rem;margin-top:.75rem}
  .practice-choices button{background:#fffefa;color:#105a44;border:1px solid #759989;border-radius:6px;
    font:inherit;font-size:.82rem;cursor:pointer;min-height:38px;padding:.25rem .46rem}
  .practice-choices button[aria-pressed="true"]{background:#dcefe4;border-color:#126046;font-weight:650}
  .practice-feedback{min-height:1.45rem;margin-top:.3rem}
  .practice-feedback[data-correct="true"]{color:#105a44}
  .practice-feedback[data-correct="false"]{color:#7a3020}
  details{margin-top:.8rem;border-top:1px solid var(--line)}
  summary{cursor:pointer;color:#105a44;font-weight:700;padding:.46rem .1rem}
  .answer{background:#edf3eb;border-radius:6px;padding:.6rem .7rem}
  .tile-groups li+li{margin-top:.25rem}
  :focus-visible{outline:3px solid #a45320;outline-offset:3px}
  .sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border:0}
  @media(max-width:850px){.review-grid{grid-template-columns:1fr}.player{position:static}}
  @media(max-width:530px){.wrap{width:calc(100% - 1.25rem)}.top{align-items:flex-start;flex-direction:column;gap:.5rem}main{padding-top:1.25rem}.workspace{padding:.8rem}}
`;

const behavior = `
  const select = document.querySelector('#round-select');
  const player = document.querySelector('#source-video');
  const panels = [...document.querySelectorAll('[data-round]')];
  const status = document.querySelector('#player-status');
  const problem = document.querySelector('#player-problem');
  let pending = null;

  function showSelectedRound() {
    for (const panel of panels) panel.hidden = panel.dataset.round !== select.value;
  }
  select.addEventListener('change', showSelectedRound);

  const pageSize = 12;
  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    return node;
  }
  function formatTimelineTime(timeMs) {
    const ms = Math.floor(timeMs);
    const seconds = Math.floor(ms / 1000);
    const pad = (number, length = 2) => String(number).padStart(length, '0');
    return pad(Math.floor(seconds / 3600)) + ':' + pad(Math.floor(seconds / 60) % 60) + ':' +
      pad(seconds % 60) + '.' + pad(ms % 1000, 3);
  }
  function timelineRow(entry) {
    const row = element('li');
    row.setAttribute('data-timeline-entry', '');
    const info = element('div', null, 'timeline-entry-header');
    const stamp = formatTimelineTime(entry.source.timeMs);
    const button = element('button', '跳至 ' + stamp, 'seek');
    button.type = 'button';
    button.dataset.ms = String(entry.source.timeMs);
    button.dataset.time = stamp;
    button.dataset.label = '快照 ' + entry.sequence;
    button.dataset.sequence = String(entry.sequence);
    const frameIndex = entry.source.frameIndex;
    if (Number.isSafeInteger(frameIndex)) button.dataset.frame = String(frameIndex);
    info.append(button, element('span', (Number.isSafeInteger(frameIndex) ? '影格 ' + frameIndex + ' · ' : '') +
      '快照 ' + entry.sequence, 'muted small'));
    const changes = element('ul', null, 'timeline-changes');
    for (const change of entry.changes) changes.append(element('li', change));
    row.append(info, changes);
    return row;
  }

  function activateTimeline(details) {
    const data = JSON.parse(details.querySelector('[data-timeline-data]').textContent);
    const entries = data.entries;
    const pages = Math.ceil(entries.length / pageSize);
    const pageSelect = details.querySelector('[data-timeline-page]');
    const previous = details.querySelector('[data-timeline-previous]');
    const next = details.querySelector('[data-timeline-next]');
    const list = details.querySelector('[data-timeline-list]');
    const pageStatus = details.querySelector('[data-timeline-status]');
    let page = 0;
    for (let i = 0; i < pages; i++) {
      const option = element('option', '第 ' + (i + 1) + ' 頁');
      option.value = String(i);
      pageSelect.append(option);
    }
    function renderPage(index) {
      page = Math.max(0, Math.min(index, pages - 1));
      const from = page * pageSize;
      const to = Math.min(from + pageSize, entries.length);
      list.replaceChildren(...entries.slice(from, to).map(timelineRow));
      pageSelect.value = String(page);
      previous.disabled = page === 0;
      next.disabled = page === pages - 1;
      pageStatus.textContent = (from + 1) + '–' + to + ' / ' + entries.length + ' 筆變化';
    }
    previous.addEventListener('click', () => renderPage(page - 1));
    next.addEventListener('click', () => renderPage(page + 1));
    pageSelect.addEventListener('change', () => renderPage(Number(pageSelect.value)));
    details.querySelector('[data-timeline-current]').addEventListener('click', () => {
      // The media element can round the exact supplied PTS to microseconds.
      const timeMs = player.currentTime * 1000 + 0.002;
      let low = 0;
      let high = entries.length;
      while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if (entries[middle].source.timeMs <= timeMs) low = middle + 1;
        else high = middle;
      }
      renderPage(Math.floor(Math.max(0, low - 1) / pageSize));
    });
    renderPage(0);
  }

  for (const details of document.querySelectorAll('[data-snapshot-timeline]')) {
    let loaded = false;
    details.addEventListener('toggle', () => {
      if (details.open && !loaded) {
        loaded = true;
        activateTimeline(details);
      }
    });
  }

  function jump() {
    if (!pending || player.readyState === 0) return;
    const item = pending;
    pending = null;
    try {
      player.currentTime = Number(item.ms) / 1000;
      status.textContent = item.label + ' · ' + item.time;
      if (item.fromPractice) {
        player.scrollIntoView({block:'start'});
        player.focus({preventScroll:true});
      } else if (matchMedia('(max-width: 850px)').matches && player.getBoundingClientRect().bottom < 0) {
        player.scrollIntoView({block:'nearest'});
      }
    } catch {
      status.textContent = '無法跳到 ' + item.time + '，請確認原影片可播放。';
    }
  }
  document.querySelector('main').addEventListener('click', event => {
    const button = event.target.closest('button[data-ms]');
    if (!button) return;
    const practiceCard = button.closest('[data-source-exercise]');
    if (practiceCard) {
      const round = panels.find(panel => panel.dataset.roundId === practiceCard.dataset.sourceRound);
      if (round) {
        select.value = round.dataset.round;
        showSelectedRound();
      }
    }
    pending = { ...button.dataset, fromPractice: Boolean(practiceCard) };
    status.textContent = player.readyState === 0 ? '正在載入原影片…' : '';
    jump();
  });
  document.querySelector('#practice').addEventListener('click', event => {
    const choice = event.target.closest('button[data-choice]');
    if (!choice) return;
    const group = choice.closest('.practice-choices');
    for (const button of group.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button === choice));
    }
    const correct = choice.dataset.choice === group.dataset.answer;
    const message = group.nextElementSibling;
    message.dataset.correct = String(correct);
    message.textContent = correct ? '判斷正確。' : '可以再試一次。';
  });
  player.addEventListener('loadedmetadata', () => {
    problem.hidden = true;
    jump();
  });
  player.addEventListener('error', () => {
    problem.hidden = false;
    status.textContent = '';
    pending = null;
  });
`;

function render(review, practice, mediaUrl, rawSnapshotsUrl) {
  const { rounds, lessons } = review;
  const options = rounds.map((round, index) => '<option value="' + index + '">第 ' + (index + 1) + ' 局 · ' +
    escape(outcomes[round.resultReview?.after ?? round.outcome] ?? '結果未知') + (round.resultReview ? '（人工更正）' : '') +
    (round.opening ? ' · ' + timeLabel(round.opening.source) : '') +
    '</option>').join('');
  const sourcePractice = practice.sourceExercises?.length ? '<section class="source-practice" aria-labelledby="source-practice-title">' +
    '<h2 id="source-practice-title">影片牌組練習</h2><div class="practice-grid">' +
    practice.sourceExercises.map(sourcePracticeCard).join('') + '</div></section>' : '';
  return `<!doctype html>
<html lang="zh-Hant-TW">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; media-src file: 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Open Mahjong｜離線復盤與練習</title>
<style>${styles}</style>
</head>
<body>
<header><div class="wrap top">
  <div><h1>離線麻將復盤</h1><p>${escape(review.profile.name)}</p></div>
  <nav aria-label="頁面導覽"><a href="#review">影片復盤</a><a href="#practice">牌型練習</a></nav>
</div></header>
<main class="wrap">
  <section id="review" aria-labelledby="review-title">
    <div class="section-title"><h2 id="review-title">影片復盤</h2><span class="pill">共 ${rounds.length} 局</span></div>
    <div class="review-grid">
      <div class="player">
        <video id="source-video" aria-label="原始牌局影片" src="${escape(mediaUrl)}" controls playsinline preload="metadata"></video>
        <div class="player-footer">
          <p id="player-status" class="player-status" role="status" aria-live="polite">從右側選局，再跳至影片時間。</p>
          <p id="player-problem" class="error" role="alert" hidden>無法播放原影片。請保留影片相對於此頁的位置，並使用支援原影片格式的瀏覽器。</p>
          <p class="file-label muted small">影片已在頁面生成時核對原檔。</p>
        </div>
      </div>
      <div class="workspace">
        <label for="round-select">選擇牌局</label><select id="round-select">${options}</select>
        ${rounds.map((round, index) => roundPanel(round, index, lessons, rawSnapshotsUrl)).join('')}
      </div>
    </div>
    <p class="review-note muted small">${escape(review.groupEvidence)}</p>
  </section>
  <section id="practice" aria-labelledby="practice-title">
    <div class="section-title"><h2 id="practice-title">牌型練習</h2></div>
    <div class="practice-grid">${practice.exercises.map(practiceCard).join('')}</div>
    ${sourcePractice}
    <h2>規則速查</h2>
    <div class="lesson-grid">${practice.lessons.map((lesson) => topicList([lesson])).join('')}</div>
  </section>
</main>
<script>${behavior}</script>
</body>
</html>
`;
}

async function digest(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function snapshotSource(path) {
  const file = await open(path, 'r');
  try {
    // The project emits source metadata before `snapshots`. Read only the
    // header, leaving large full-resolution exports out of the page renderer.
    const bytes = Buffer.alloc(64 * 1024);
    const { bytesRead } = await file.read(bytes);
    const header = bytes.subarray(0, bytesRead).toString('utf8');
    const boundary = /,\s*"snapshots"\s*:/u.exec(header);
    if (!boundary) return null;
    try {
      return JSON.parse(header.slice(0, boundary.index) + '}').source ?? null;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      return null;
    }
  } finally {
    await file.close();
  }
}

async function rawSnapshotLink(requested, reviewPath, realBase, expectedSource) {
  try {
    const path = await realpath(requested ?? resolve(dirname(resolve(reviewPath)), 'video-snapshots.json'));
    const local = relative(realBase, path);
    if (isAbsolute(local) || !local) throw new Error('Place the snapshot export and study page on the same drive.');
    let source = await snapshotSource(path);
    if (!source && requested) source = JSON.parse(await readFile(path, 'utf8')).source;
    if (source?.kind !== 'video' || source.sha256 !== expectedSource.sha256) {
      throw new Error('The snapshot export does not match the review source.');
    }
    return local.split(sep).map(encodeURIComponent).join('/');
  } catch (error) {
    if (requested) throw error;
    return null;
  }
}

function verifySourceExercises(practice, review) {
  if (practice.sourceExercises == null) return;
  if (!Array.isArray(practice.sourceExercises)) throw new Error('Invalid source-backed exercises.');
  const rounds = new Map(review.rounds.map(round => [round.id, round]));
  const ids = new Set();
  const allowed = ['chi', 'pon', 'kong'];
  for (const exercise of practice.sourceExercises) {
    const round = rounds.get(exercise?.roundId);
    const time = exercise?.source?.timeMs;
    const frame = exercise?.source?.frameIndex;
    const opening = round?.opening?.source;
    const ending = round?.ending?.source;
    if (!round || typeof exercise.id !== 'string' || !exercise.id || ids.has(exercise.id) ||
        typeof exercise.title !== 'string' || !Object.hasOwn(positions, exercise.position) ||
        exercise.sourceSha256 !== review.source.sha256 || !Number.isFinite(time) || time < 0 || !Number.isSafeInteger(frame) || frame < 0 ||
        (opening && (time < opening.timeMs || (Number.isSafeInteger(opening.frameIndex) && frame < opening.frameIndex))) ||
        (ending && (time > ending.timeMs || (Number.isSafeInteger(ending.frameIndex) && frame > ending.frameIndex))) ||
        !Array.isArray(exercise.tiles) || exercise.tiles.length < 3 || exercise.tiles.length > 4 ||
        !Array.isArray(exercise.choices) || exercise.choices.length !== allowed.length ||
        !allowed.every(kind => exercise.choices.some(choice => choice?.kind === kind && typeof choice.label === 'string')) ||
        !allowed.includes(exercise.answer?.kind) || typeof exercise.answer.explanation !== 'string' ||
        exercise.answer.ruleSource !== practice.profile.source) {
      throw new Error('Invalid practice exercise or source locator.');
    }
    ids.add(exercise.id);
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    review: { type: 'string' }, practice: { type: 'string' }, video: { type: 'string' }, output: { type: 'string' },
    snapshots: { type: 'string' },
  } });
  if (!values.review || !values.practice || !values.video || !values.output) {
    throw new Error('Usage: node render-study.mjs --review <review.json> --practice <practice.json> --video <local.mp4> --output <study.html> [--snapshots <video.json>]');
  }
  const [review, practice, videoPath] = await Promise.all([
    readFile(values.review, 'utf8').then(JSON.parse), readFile(values.practice, 'utf8').then(JSON.parse), realpath(values.video),
  ]);
  if (review.source?.kind !== 'video' || !/^[a-f0-9]{64}$/.test(review.source.sha256) ||
      !Array.isArray(review.rounds) || !review.rounds.length || !Array.isArray(review.lessons) ||
      !practice.profile?.id || practice.profile.id !== review.profile?.id ||
      !Array.isArray(practice.exercises) || !Array.isArray(practice.lessons)) {
    throw new Error('Invalid study input: expected a video review and exercises using the same rule profile.');
  }
  if (await digest(videoPath) !== review.source.sha256) {
    throw new Error('The video SHA-256 does not match the review source.');
  }
  verifySourceExercises(practice, review);
  const output = resolve(values.output);
  const base = dirname(output);
  await mkdir(base, { recursive: true });
  const realBase = await realpath(base);
  const mediaPath = relative(realBase, videoPath);
  if (isAbsolute(mediaPath)) throw new Error('Place the HTML and source video on the same drive.');
  const mediaUrl = mediaPath.split(sep).map(encodeURIComponent).join('/');
  if (!/\.html?$/i.test(output) || !mediaPath) throw new Error('Choose a separate .html file for the study page.');
  try {
    const existing = await realpath(output);
    if (existing === videoPath) throw new Error('The study page cannot replace the source video.');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const rawSnapshotsUrl = await rawSnapshotLink(values.snapshots, values.review, realBase, review.source);
  await writeFile(output, render(review, practice, mediaUrl, rawSnapshotsUrl), { encoding: 'utf8', flag: 'wx' });
  console.log(JSON.stringify({ output: pathToFileURL(output).href, rounds: review.rounds.length, exercises: practice.exercises.length }));
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
