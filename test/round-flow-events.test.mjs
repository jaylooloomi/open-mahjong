import assert from 'node:assert/strict';
import { test } from 'node:test';
import { flowCategories, formatFlow } from '../src/phase1/round-flow-events.mjs';

function locator(frameIndex) {
  return { timeMs: frameIndex * 100, frameIndex, originalTimeMs: frameIndex * 100 + 2000, originalFrameIndex: frameIndex + 20 };
}

function row(sequence, type, fields = {}) {
  return { sequence, type, source: locator(sequence), ...fields };
}

test('represents every event type with a user-facing description and both source locators', () => {
  const events = [
    row(0, 'round-start'),
    row(1, 'discard-animation', { position: 'top', tile: '1p', source: locator(0) }),
    row(2, 'discard-row-change', { position: 'left', before: [], after: ['2m'] }),
    row(3, 'visible-meld-change', { position: 'bottom', before: null, after: [{ shape: 'pon', tiles: ['P', 'P', 'P'] }] }),
    row(4, 'active-seat-change', { value: 'left' }),
    row(5, 'countdown-change', { value: { position: 'left', seconds: 0 } }),
    row(6, 'wall-count-change', { value: 53, before: 54 }),
    row(7, 'action-prompt-change', { value: { visible: true, labels: ['碰'], buttons: [
      { kind: 'action', label: '碰', enabled: true }, { kind: 'action', label: '吃', enabled: false },
      { kind: 'action', label: null, enabled: null },
    ] } }),
    row(8, 'observation-gap-start'),
    row(9, 'observation-gap-end'),
    row(10, 'round-end', { outcome: 'win', settlementKind: 'self-draw-overlay' }),
    row(11, 'post-result-settlement', { settlement: {
      display: { fields: {
        handWinnings: { label: '當手贏得', text: '2,975', value: 2975 },
        totalTai: { label: '總台數', text: '4', value: 4 },
      } },
      roles: { bottom: { position: 'bottom', label: '自摸' }, right: null },
      currencyDeltas: { right: { position: 'right', text: '-1,300', value: -1300 } },
      visibleLineItems: [{ label: '白板', tai: 1 }],
    } }),
  ];
  const document = { events: events.toReversed() };
  const result = formatFlow(document);
  assert.deepEqual(result.map(({ sequence }) => sequence), events.map(({ sequence }) => sequence));
  assert.deepEqual(new Set(result.map(({ category }) => category)), new Set(Object.keys(flowCategories)));
  assert.deepEqual(result.map(({ sequence, category, label, title, detail, ...source }) => source), events.map(event => event.source));
  assert.deepEqual(document.events, events.toReversed());
  assert.equal(result[1].title, '對家捨牌動畫 · 一筒');
  assert.match(result[2].detail, /未見牌面.*二萬/u);
  assert.match(result[3].detail, /刻子 白板、白板、白板/u);
  assert.equal(result[4].title, '輪到左家');
  assert.equal(result[5].title, '左家倒數 0 秒');
  assert.equal(result[6].title, '牌山餘牌 53 張');
  assert.equal(result[7].title, '畫面顯示「碰」');
  assert.match(result[7].detail, /碰（可用）.*吃（停用）.*文字未辨（狀態未辨）.*是否採用仍待確認/u);
  assert.equal(result[8].label, '缺口開始');
  assert.equal(result[9].label, '缺口結束');
  assert.equal(result[10].title, '本局結束 · 自摸');
  assert.equal(result[11].title, '底家自摸 · 4 台 · 2,975 神幣');
  assert.match(result[11].detail, /右家 -1,300.*白板 1 台/u);
});

test('preserves unknown states and distinguishes later from same-frame tile recognition', () => {
  const events = [
    row(0, 'discard-animation', { position: 'right', tile: null, identified: { tile: '9p', source: locator(1) } }),
    row(1, 'discard-animation', { position: 'right', tile: null, identified: { tile: 'F', source: locator(1) } }),
    row(2, 'discard-animation', { position: 'left', tile: null }),
    row(3, 'active-seat-change', { value: null }),
    row(4, 'countdown-change', { value: null }),
    row(5, 'wall-count-change', { value: null }),
    row(6, 'action-prompt-change', { value: null }),
    row(7, 'round-end', { outcome: 'draw' }),
  ];
  const result = formatFlow({ events });
  assert.equal(result[0].title, '右家捨牌動畫 · 牌面未辨');
  assert.equal(result[0].detail, '動畫開始時牌面未辨。短片 00:00.100 辨識為九筒。');
  assert.equal(result[1].title, '右家捨牌動畫 · 發財');
  assert.equal(result[2].detail, '這段捨牌動畫的牌面未確認。');
  assert.deepEqual(result.slice(3, 7).map(({ title }) => title), ['輪次未確認', '倒數未讀到', '餘牌未讀到', '操作提示未讀到']);
  assert.equal(result[7].title, '本局結束 · 流局');
});
