import { isCliEntry } from '../src/shared/cli-entry.mjs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { readSnapshotDocument } from '../src/phase1/read-snapshots.mjs';
import { classifyVisibleGroup, evaluateHandShape, RULE_PROFILE } from '../src/shared/rules-tw16.mjs';
import { evaluateCallEvidence } from '../src/shared/study-calls.mjs';
import { generateSyntheticExercises } from '../src/phase1/synthetic-study.mjs';
import { postRoundWindows } from './post-round-replay.mjs';
import { reviewRevealExamples } from '../src/phase1/review-reveals.mjs';
import { buildSourceExercises } from '../src/phase1/source-practice.mjs';
import { reviewedRoundResults } from '../src/phase1/reviewed-result.mjs';

const lessons = [
  { id: 'sequence', text: '同一門數牌的三張連號可組成順子，三張字牌不能組成順子。三四萬是雙頭，補二萬或五萬都能成順。八九條是站壁（邊張），補七條才能成順。', source: '牌支的組合，第 1–2 頁；華人麻將競技聯盟，第三節' },
  { id: 'triplet', text: '三張同牌可以組成刻子。碰牌時，以手中的兩張同牌配上別家捨出的同一張牌。', source: '牌支的組合，第 1–2 頁；華人麻將競技聯盟，第四節' },
  { id: 'kong', text: '四張同牌可組成槓。暗槓、加槓和用他家捨牌成立的碰槓有各自的成立方式，組牌時一組槓只算一個面子。', source: '華人麻將競技聯盟，第五節' },
  { id: 'normal-win', text: '一般胡牌牌型由五組面子和一對將組成。組牌練習只檢查這項條件。', source: '華人麻將競技聯盟，第六節' },
  { id: 'draw', text: '競賽規則把無人胡牌且已摸到規定牌牆界線的情況列為流局。復盤仍以該影片能確認的終局畫面記錄結果。', source: '華人麻將競技聯盟，第九節' },
];

const suited = ['1m', '2m', '3m', '4m', '5m', '6m', '7p', '8p', '9p', '1s', '2s', '3s'];
const practice = [
  { id: 'all-concealed', title: '找出五組面子和一對將', concealed: [...suited, 'E', 'E', 'E', 'N', 'N'], melds: [] },
  { id: 'exposed-kong', title: '將已副露的一組順子與一組槓一起計算', concealed: [...suited.slice(3), 'N', 'N'],
    melds: [{ type: 'chi', tiles: ['1m', '2m', '3m'] }, { type: 'kong', tiles: ['F', 'F', 'F', 'F'] }] },
  { id: 'mixed-honors', title: '檢查三張字牌能否成順', concealed: [...suited, 'E', 'S', 'W', 'N', 'N'], melds: [] },
  { id: 'hidden-tiles', title: '處理一張未能辨識的牌', concealed: [...suited, 'E', 'E', null, 'N', 'N'], melds: [] },
];

const calls = [
  { id: 'chi-from-previous', title: '上家捨出二萬，能用一萬和三萬組順嗎？',
    call: { type: 'chi', actorSeat: 'bottom', discardedBy: 'left', discardedTile: '2m', handTiles: ['1m', '3m'] } },
  { id: 'chi-other-seat', title: '對家捨出二萬，可以用同一副牌吃嗎？',
    call: { type: 'chi', actorSeat: 'bottom', discardedBy: 'top', discardedTile: '2m', handTiles: ['1m', '3m'] } },
  { id: 'pon', title: '手中有兩張紅中，可用右家的紅中碰嗎？',
    call: { type: 'pon', actorSeat: 'bottom', discardedBy: 'right', discardedTile: 'C', handTiles: ['C', 'C'] } },
  { id: 'concealed-kong', title: '手中四張相同的牌是暗槓所需的牌形嗎？',
    call: { type: 'concealed-kong', actorSeat: 'bottom', handTiles: ['5p', '5p', '5p', '5p'] } },
  { id: 'added-kong', title: '已碰三張發，手中又有一張發，如何組成加槓？',
    call: { type: 'added-kong', actorSeat: 'bottom', handTiles: ['F'], priorPon: ['F', 'F', 'F'] } },
  { id: 'discard-kong', title: '用右家捨牌明槓，但手中有一張牌看不清楚',
    call: { type: 'discard-kong', actorSeat: 'bottom', discardedBy: 'right', discardedTile: '9s', handTiles: ['9s', '9s', null] } },
  { id: 'chi-two-sided', title: '雙頭練習：上家捨出五萬，手中的三萬和四萬能組順嗎？',
    call: { type: 'chi', actorSeat: 'bottom', discardedBy: 'left', discardedTile: '5m', handTiles: ['3m', '4m'] } },
  { id: 'chi-edge', title: '站壁練習：上家捨出六條，手中的八條和九條能組順嗎？',
    call: { type: 'chi', actorSeat: 'bottom', discardedBy: 'left', discardedTile: '6s', handTiles: ['8s', '9s'] },
    note: '八九條只能補七條組成七八九條。' },
  { id: 'chi-prompt-unknown', title: '畫面顯示「吃」。上家捨出五筒，選用的手牌只看清四筒，能核對吃牌的基本條件嗎？',
    call: { type: 'chi', actorSeat: 'bottom', discardedBy: 'left', discardedTile: '5p', handTiles: ['4p', null] },
    note: '單看操作提示或「過」，未亮出的手牌與玩家意圖仍未知。' },
];

export function buildPractice() {
  return {
    profile: RULE_PROFILE,
    lessons,
    exercises: [
      ...practice.map(({ id, title, concealed, melds }) => ({
        id, title, concealed: [...concealed], melds: structuredClone(melds),
        answer: evaluateHandShape({ concealed, melds }),
      })),
      ...calls.map(({ id, title, call, note }) => {
        const answer = evaluateCallEvidence(call);
        if (note) answer.explanation += ' ' + note;
        return { id, title, call: structuredClone(call), answer };
      }),
    ],
  };
}

export function buildStudyPractice(review) {
  return { ...buildPractice(), sourceExercises: buildSourceExercises(review) };
}

function openingEvidence(snapshot) {
  const animation = snapshot?.state.discardAnimation;
  if (animation?.position) return {
    source: snapshot.source, proof: 'discard-animation', position: animation.position,
    tile: animation.tile ?? null, bounds: animation.bounds ?? null,
  };
  if (!snapshot) return null;
  const seats = snapshot.state.seats.filter(seat => seat.discards?.length > 0);
  if (seats.length === 1 && seats[0].discards.length === 1) {
    return { source: snapshot.source, proof: 'visible-discard', position: seats[0].position, tile: seats[0].discards[0] };
  }
  return { source: snapshot.source, proof: 'recorded-opening', position: null, tile: null };
}

function stableVisibleGroups(bySequence, round) {
  const observations = new Map();
  for (let sequence = round.firstSnapshot; sequence <= round.lastSnapshot; sequence++) {
    const snapshot = bySequence.get(sequence);
    for (const seat of snapshot.state.seats) {
      for (const tiles of seat.melds ?? []) {
        const type = classifyVisibleGroup(tiles);
        if (!type) continue;
        const key = seat.position + ':' + tiles.slice().sort().join(',');
        const row = observations.get(key) ?? {
          position: seat.position, type, tiles, firstObserved: snapshot.source, lastObserved: snapshot.source, observations: 0,
          topic: { chi: 'sequence', pon: 'triplet', kong: 'kong' }[type],
        };
        if (row.observations && row.lastObserved.timeMs === snapshot.source.timeMs) continue;
        row.lastObserved = snapshot.source;
        row.observations++;
        observations.set(key, row);
      }
    }
  }
  return [...observations.values()].filter(row => row.observations >= 2 &&
    row.lastObserved.timeMs - row.firstObserved.timeMs >= 500);
}

function partialFaceExamples(bySequence, round) {
  const found = new Map();
  for (let sequence = round.firstSnapshot; sequence <= round.lastSnapshot; sequence++) {
    const snapshot = bySequence.get(sequence);
    for (const seat of snapshot.state.seats) {
      for (const group of seat.visibleMeldFaces ?? []) {
        if (!group.faces.some(Boolean) || group.sizeConfirmed) continue;
        const key = JSON.stringify([seat.position, group.groupIndex, group.faces]);
        const previous = found.get(key);
        if (!previous) found.set(key, {
          position: seat.position, groupIndex: group.groupIndex,
          faces: group.faces, source: snapshot.source, repeated: false,
        });
        else if (snapshot.source.timeMs - previous.source.timeMs >= 500) previous.repeated = true;
      }
    }
  }
  return [...found.values()].filter(row => row.repeated);
}

function visiblePromptExamples(bySequence, round) {
  const observed = new Map();
  for (let sequence = round.firstSnapshot; sequence <= round.lastSnapshot; sequence++) {
    const snapshot = bySequence.get(sequence);
    const prompts = snapshot.state.actionPrompts;
    if (!prompts?.visible || !Array.isArray(prompts.labels)) continue;
    const labels = [...new Set(prompts.labels.filter(label => typeof label === 'string' && label.length))].sort();
    if (!labels.length) continue;
    const key = JSON.stringify(labels);
    if (!observed.has(key)) observed.set(key, { labels, source: snapshot.source });
  }
  return [...observed.values()];
}

function endingEvidence(bySequence, round) {
  if (!round.end) return null;
  const end = bySequence.get(round.lastSnapshot);
  const proof = end.state.settlement?.kind ?? 'observed-outcome';
  let priorTable = null;
  if (proof === 'winner-badge') {
    for (let sequence = round.lastSnapshot - 1; sequence >= round.firstSnapshot; sequence--) {
      const snapshot = bySequence.get(sequence);
      if (snapshot.state.observation !== 'table') continue;
      priorTable = snapshot.source;
      break;
    }
  }
  return { source: end.source, proof, bounds: end.state.settlement?.badgeBounds ?? null, priorTable };
}

function displayedSettlement(bySequence, round, window) {
  if (!window) return null;
  let current = null;
  let best = null;
  for (let sequence = round.lastSnapshot; ; sequence++) {
    const snapshot = bySequence.get(sequence);
    if (!snapshot || snapshot.source.timeMs >= window.endMs) break;
    const settlement = snapshot.state.settlement;
    const roles = Object.values(settlement?.roles ?? {}).filter(Boolean).map(({ position, label }) => ({ position, label }));
    const deltas = Object.values(settlement?.currencyDeltas ?? {}).filter(Boolean)
      .map(({ position, text, value }) => ({ position, text, value }));
    const lineItems = (settlement?.visibleLineItems ?? []).map(({ slot, label, tai }) => ({ slot, label, tai }));
    if (!settlement?.display && !roles.length && !deltas.length && !lineItems.length) {
      current = null;
      continue;
    }
    const values = Object.values(settlement.display?.fields ?? {}).map(({ label, text, value }) => ({ label, text, value }));
    const key = JSON.stringify([values, roles, deltas, lineItems]);
    if (current?.key !== key) {
      const namedValues = values.filter(field => field.text !== null).length;
      const itemValues = lineItems.reduce((count, item) => count + Number(item.label !== null) + Number(item.tai !== null), 0);
      current = { key, source: snapshot.source, values, roles, deltas, lineItems,
        known: roles.length + deltas.length + namedValues + itemValues };
    }
    const next = bySequence.get(sequence + 1);
    const duration = Math.min(next?.source.timeMs ?? window.endMs, window.endMs) - current.source.timeMs;
    if (duration >= 180 && (!best || current.known > best.known ||
      (current.known === best.known && duration > best.visibleForMs))) {
      best = { source: current.source, values: current.values, roles: current.roles, deltas: current.deltas,
        lineItems: current.lineItems, known: current.known, visibleForMs: duration };
    }
  }
  return best;
}

const timelineSeats = { bottom: '下方', left: '左方', top: '上方', right: '右方' };
const timelinePhases = { table: '牌桌畫面', settlement: '結果畫面', unknown: '牌桌暫時無法確認' };
const timelineHonors = { E: '東', S: '南', W: '西', N: '北', C: '中', F: '發', P: '白板' };

function timelineTile(tile) {
  const suitedTile = /^([1-9])([mps])$/u.exec(tile);
  if (suitedTile) return '一二三四五六七八九'[Number(suitedTile[1]) - 1] + { m: '萬', p: '筒', s: '索' }[suitedTile[2]];
  if (typeof tile === 'string' && /^[春夏秋冬梅蘭菊竹]$/u.test(tile)) return tile;
  return Object.hasOwn(timelineHonors, tile) ? timelineHonors[tile] : '未知';
}

function timelineTiles(tiles) {
  return tiles.length ? tiles.map(timelineTile).join('、') : '無';
}

function promptsText(prompts) {
  if (!prompts?.visible) return null;
  const buttons = prompts.buttons?.filter(button => button.label);
  if (buttons?.length) return buttons.map(({ label, enabled }) => enabled == null ? label
    : label + (enabled ? '（可選）' : '（不可選）')).join('、');
  return prompts.labels?.length ? prompts.labels.join('、') : '文字未知';
}

function meldsText(seat) {
  if (Array.isArray(seat.melds)) return seat.melds.length
    ? seat.melds.map(group => Array.isArray(group) ? timelineTiles(group) : '未知').join(' ／ ') : '無';
  const partial = seat.visibleMeldFaces?.some(group => group.faces.some(Boolean))
    ? seat.visibleMeldFaces.map(group => '第 ' + (group.groupIndex + 1) + ' 組 ' + timelineTiles(group.faces)).join(' ／ ') : null;
  if (seat.visibleMeldGroups != null) return '可見 ' + seat.visibleMeldGroups + ' 組' + (partial ? '（' + partial + '）' : '');
  return partial;
}

function timelineFields(state) {
  const animation = state.discardAnimation;
  const marker = state.discardMarker;
  const outcome = state.settlement?.outcome;
  const issues = new Set(state.issues.map(issue => issue.path));
  const markerPosition = timelineSeats[marker?.position];
  const fields = [
    ['phase', '畫面', timelinePhases[state.observation] ?? null],
    ['animation', '捨牌動畫', animation?.position ? timelineSeats[animation.position] + ' ' + timelineTile(animation.tile) : null],
    ['marker', '捨牌標記', markerPosition && Number.isSafeInteger(marker.row) && Number.isSafeInteger(marker.column)
      ? markerPosition + '第 ' + (marker.row + 1) + ' 排、第 ' + (marker.column + 1) + ' 張' : null],
    ['turn', '出牌方', timelineSeats[state.activeSeat] ?? null],
    ['timer', '倒數', Number.isSafeInteger(state.countdownSeconds) ? state.countdownSeconds + ' 秒' : null],
    ['wall', '剩餘牌數', Number.isSafeInteger(state.remainingTiles) ? state.remainingTiles + ' 張' : null],
    ['prompts', '操作提示', promptsText(state.actionPrompts), '未辨識到操作提示'],
    ['outcome', '終局', outcome === 'win' ? '胡牌' : outcome === 'draw' ? '流局' : null],
  ];
  for (const [index, seat] of state.seats.entries()) {
    const position = timelineSeats[seat.position];
    const uncertain = issues.has('/seats/' + index + '/discards');
    const discards = Array.isArray(seat.discards) ? timelineTiles(seat.discards) + (uncertain ? '（可能缺漏）' : '') : null;
    const flowers = Array.isArray(seat.flowers) ? timelineTiles(seat.flowers) : seat.flowerDisplay === true ? '可見，牌面未知' : null;
    fields.push(
      [seat.position + '-discards', position + '捨牌', discards],
      [seat.position + '-hand', position + '可見手牌', Array.isArray(seat.hand) ? timelineTiles(seat.hand) : null],
      [seat.position + '-backs', position + '未副露張數', Number.isSafeInteger(seat.concealedCount) ? seat.concealedCount + ' 張' : null],
      [seat.position + '-melds', position + '副露', meldsText(seat)],
      [seat.position + '-flowers', position + '花牌', flowers],
    );
  }
  return fields;
}

function snapshotTimeline(bySequence, round) {
  const entries = [];
  let snapshotCount = 0;
  let previous = new Map();
  for (let sequence = round.firstSnapshot; sequence <= round.lastSnapshot; sequence++) {
    const snapshot = bySequence.get(sequence);
    if (snapshot.roundId !== round.id) continue;
    const changes = snapshotCount === 0 ? [round.start ? '開局快照' : '本局首筆快照'] : [];
    const current = new Map();
    for (const [key, label, value, removed] of timelineFields(snapshot.state)) {
      const prior = previous.get(key) ?? null;
      if (prior !== value) changes.push(value === null ? removed ?? label + '：未知' : label + '：' + value);
      current.set(key, value);
    }
    if (sequence === round.lastSnapshot) {
      if (round.end) changes.push('終局快照');
      else if (!changes.length) changes.push('本局最後一筆快照');
    }
    if (changes.length) entries.push({ sequence, source: snapshot.source, changes });
    snapshotCount++;
    previous = current;
  }
  return { snapshotCount, firstSequence: round.firstSnapshot, lastSequence: round.lastSnapshot, entries };
}

export function buildTeachingReview(document, { reveals } = {}) {
  const input = readSnapshotDocument(document);
  if (input.source.kind !== 'video') throw new Error('The teaching review expects a finished video export.');
  const bySequence = new Map(input.snapshots.map(snapshot => [snapshot.sequence, snapshot]));
  const revealExamples = reviewRevealExamples(input, reveals);
  const resultWindows = new Map(postRoundWindows(input).map(window => [window.roundId, window]));
  const reviewedResults = reviewedRoundResults(input);
  return {
    profile: RULE_PROFILE,
    source: input.source,
    groupEvidence: '牌組範例取自間隔至少半秒的相同可見牌面。牌形和遊戲中選擇的動作分開記錄。',
    lessons,
    rounds: input.rounds.map(round => {
      const start = round.start ? bySequence.get(round.firstSnapshot) : null;
      const resultReview = reviewedResults.get(round.id);
      const lessonOutcome = resultReview?.after ?? round.outcome;
      return {
        id: round.id, status: round.status, outcome: round.outcome,
        ...(resultReview && { resultReview }),
        opening: openingEvidence(start),
        ending: endingEvidence(bySequence, round),
        postResultReveal: revealExamples.get(round.id) ?? null,
        displayedSettlement: displayedSettlement(bySequence, round, resultWindows.get(round.id)),
        handShape: { status: 'unknown', reason: '影片輸出未提供足以驗證胡牌牌型的完整手牌與副露。' },
        visibleGroupExamples: stableVisibleGroups(bySequence, round),
        visiblePromptExamples: visiblePromptExamples(bySequence, round),
        partialFaceExamples: partialFaceExamples(bySequence, round),
        snapshotTimeline: snapshotTimeline(bySequence, round),
        topic: lessonOutcome === 'win' ? 'normal-win' : lessonOutcome === 'draw' ? 'draw' : null,
      };
    }),
  };
}

async function main() {
  const [, , command, first, second, third] = process.argv;
  const output = command === 'review' ? second : first;
  if (!output || !['practice', 'review', 'generate'].includes(command)) {
    throw new Error('Usage: node scripts/teach.mjs practice <output.json> OR review <video.json> <output.json> [post-round-reveals.json] OR generate <output.json> <seed> <count>');
  }
  let report;
  if (command === 'generate') {
    if (!/^\d+$/.test(second ?? '') || !/^\d+$/.test(third ?? '')) {
      throw new Error('Provide a numeric seed and exercise count.');
    }
    const seed = Number(second);
    report = { profile: RULE_PROFILE, lessons, seed,
      exercises: generateSyntheticExercises({ seed, count: Number(third) }) };
  } else {
    const reveals = command === 'review' && third ? JSON.parse(await readFile(third, 'utf8')) : null;
    report = command === 'practice' ? buildPractice() : buildTeachingReview(await readFile(first, 'utf8'), { reveals });
  }
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ profile: report.profile.id, rounds: report.rounds?.length, exercises: report.exercises?.length }));
}

export async function runCli() {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

if (isCliEntry(import.meta.url)) await runCli();
