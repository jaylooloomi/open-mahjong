export const flowCategories = Object.freeze({
  round: '牌局', discard: '捨牌', river: '牌河', meld: '可見牌組', turn: '輪次',
  countdown: '倒數', wall: '餘牌', prompt: '操作提示', gap: '辨識缺口', settlement: '結算',
});

const positions = { bottom: '底家', left: '左家', top: '對家', right: '右家' };
const honors = { E: '東風', S: '南風', W: '西風', N: '北風', C: '紅中', F: '發財', P: '白板' };
const numerals = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
const suits = { m: '萬', p: '筒', s: '條' };
const shapes = { chi: '順子', pon: '刻子', kong: '槓子' };

function tileName(code) {
  if (Object.hasOwn(honors, code)) return honors[code];
  const match = /^([1-9])([mps])$/u.exec(code);
  return match ? numerals[Number(match[1])] + suits[match[2]] : '牌面未辨';
}

function timeLabel(ms) {
  const ticks = Math.round(ms);
  const pad = (n, length) => String(n).padStart(length, '0');
  return `${pad(Math.floor(ticks / 60000), 2)}:${pad(Math.floor(ticks / 1000) % 60, 2)}.${pad(ticks % 1000, 3)}`;
}

function tileList(codes) {
  if (!Array.isArray(codes)) return '未確認';
  return codes.length ? codes.map(tileName).join('、') : '未見牌面';
}

function groupList(groups) {
  if (!Array.isArray(groups)) return '未確認';
  if (!groups.length) return '未見可辨的牌組';
  return groups.map(group => `${shapes[group.shape] ?? '牌組'} ${tileList(group.tiles)}`).join(' · ');
}

function describeDiscard(event, seat) {
  const later = event.identified;
  const sameFrame = later?.source?.frameIndex != null && later.source.frameIndex === event.source.frameIndex;
  const sameTime = later?.source?.timeMs === event.source.timeMs;
  const tile = event.tile ?? ((sameFrame || sameTime) ? later?.tile : null);
  const resolvedLater = later?.tile && Number.isFinite(later.source?.timeMs) && later.source.timeMs > event.source.timeMs;
  let detail = '這段捨牌動畫的牌面未確認。';
  if (tile != null) detail = '捨牌動畫中的可見牌面。';
  else if (resolvedLater) detail = `動畫開始時牌面未辨。短片 ${timeLabel(later.source.timeMs)} 辨識為${tileName(later.tile)}。`;
  return ['discard', '捨牌', `${seat}捨牌動畫 · ${tileName(tile)}`, detail];
}

function describePrompt(value) {
  if (value?.visible !== true) return ['prompt', '操作提示', '操作提示未讀到', '這一刻沒有可確認的提示選項。'];
  const options = Array.isArray(value.labels) ? value.labels.filter(Boolean) : [];
  const usable = value.buttons?.filter(button => button.kind === 'action' && button.enabled === true && button.label)
    .map(button => button.label) ?? [];
  const known = options.length ? options : usable;
  const buttons = value.buttons?.map(button => {
    const status = button.enabled === true ? '可用' : button.enabled === false ? '停用' : '狀態未辨';
    return `${button.label ?? '文字未辨'}（${status}）`;
  });
  const uncertainty = '是否採用仍待確認。';
  return ['prompt', '操作提示',
    known.length ? `畫面顯示「${known.join('、')}」` : '顯示操作提示',
    buttons?.length ? `${buttons.join('、')}。${uncertainty}` : `記錄畫面顯示的選項。${uncertainty}`];
}

function describeSettlement(settlement) {
  const fields = settlement?.display?.fields ?? {};
  const badges = Object.values(settlement?.roles ?? {}).filter(Boolean);
  const role = badges.map(data => (positions[data.position] ?? '座位未辨') + data.label).join('、');
  const tai = fields.totalTai?.value;
  const handWinnings = fields.handWinnings;
  const deltas = Object.values(settlement?.currencyDeltas ?? {}).filter(Boolean).map(data =>
    `${positions[data.position] ?? '座位未辨'} ${data.text ?? data.value}`);
  const lines = (settlement?.visibleLineItems ?? []).filter(item => item.label != null || item.tai != null)
    .map(item => `${item.label ?? '項目未辨'}${item.tai == null ? '' : ` ${item.tai} 台`}`);
  const fieldText = Object.values(fields).filter(field => field.text != null)
    .map(field => `${field.label} ${field.text}`);
  const title = [role || '局後結算', Number.isFinite(tai) ? `${tai} 台` : null,
    handWinnings?.text != null ? `${handWinnings.text} 神幣` : null].filter(Boolean).join(' · ');
  return ['settlement', '結算', title, [...fieldText, ...deltas, ...lines].join(' · ') || '局後畫面顯示結算。'];
}

function describeEvent(event) {
  const seat = positions[event.position] ?? '座位未辨';
  const value = event.value;
  switch (event.type) {
    case 'round-start':
      return ['round', '開局', '本局開始', '首張可確認的捨牌動畫。'];
    case 'discard-animation':
      return describeDiscard(event, seat);
    case 'discard-row-change':
      return ['river', '牌河', `${seat}牌河更新`, `原先 ${tileList(event.before)} → 畫面顯示 ${tileList(event.after)}`];
    case 'visible-meld-change':
      return ['meld', '可見牌組', `${seat}可見牌組更新`, `${groupList(event.before)} → ${groupList(event.after)}`];
    case 'active-seat-change':
      return ['turn', '輪次', positions[value] ? `輪到${positions[value]}` : '輪次未確認', '依畫面上的輪次標記。'];
    case 'countdown-change':
      return ['countdown', '倒數', value ? `${positions[value.position] ?? '座位未辨'}倒數 ${value.seconds} 秒` : '倒數未讀到', '依畫面顯示的倒數。'];
    case 'wall-count-change':
      return ['wall', '餘牌', Number.isFinite(value) ? `牌山餘牌 ${value} 張` : '餘牌未讀到',
        Number.isFinite(event.before) && Number.isFinite(value) ? `上一次可辨數字為 ${event.before} 張。` : '依畫面顯示的牌山餘牌。'];
    case 'action-prompt-change':
      return describePrompt(value);
    case 'observation-gap-start':
      return ['gap', '缺口開始', '開始一段辨識缺口', '這段畫面無法確認牌桌狀態。'];
    case 'observation-gap-end':
      return ['gap', '缺口結束', '畫面恢復可辨', '到這一幀重新取得可辨的畫面。'];
    case 'round-end': {
      const ending = event.outcome === 'draw' ? '流局'
        : event.outcome === 'win' ? (event.settlementKind === 'self-draw-overlay' ? '自摸' : '胡牌') : '終局結果未辨';
      return ['round', '終局', `本局結束 · ${ending}`, '依畫面中的終局標記。'];
    }
    case 'post-result-settlement':
      return describeSettlement(event.settlement);
    default:
      throw new Error('No displayed label for event type ' + event.type);
  }
}

export function formatFlow(document) {
  return document.events.toSorted((a, b) => a.source.timeMs - b.source.timeMs || a.sequence - b.sequence).map(event => {
    const [category, label, title, detail] = describeEvent(event);
    const { timeMs, frameIndex, originalTimeMs, originalFrameIndex } = event.source;
    return { sequence: event.sequence, category, label, title, detail, timeMs, frameIndex, originalTimeMs, originalFrameIndex };
  });
}
