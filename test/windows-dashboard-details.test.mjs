import assert from 'node:assert/strict';
import test from 'node:test';
import { describeBoardEvidence, describeCandidateDetails, describeCapture, describeNextStrategy } from '../web/windows/dashboard.mjs';
import { describeLiveEvent } from '../web/windows/live-events.mjs';

test('native candidate details preserve known waits, calibrated estimates and separate evidence for every seat', () => {
  const details = describeCandidateDetails({
    tile: '6m', reasons: ['可推進手牌', '公開資料不足，整體放槍未確認'],
    dealInRisk: { bySeat: [
      { position: 'left', level: 'medium', evidence: ['visible-wait', 'reading-discard'],
        tenpai: { state: 'ready', waits: ['3m', '6m'] } },
      { position: 'top', level: 'low', evidence: ['visible-non-wait'], tenpai: { state: 'not-ready', waits: [] } },
      { position: 'right', probability: .01, calibrated: true, evidence: [], tenpai: {
        state: null, waits: null, probability: .34, calibrated: false, waitProbability: .09, waitCalibrated: true,
      } },
    ] },
  });
  assert.deepEqual(details.opponents, [
    { seat: '左家', observed: ['已聽牌', '牌形等待 3萬、6萬', '放槍風險 中'], estimates: [],
      evidence: ['候選牌符合可確認的牌形等待', '牌河可見同牌'] },
    { seat: '對家', observed: ['未聽牌', '牌形等待 無', '放槍風險 低'], estimates: [],
      evidence: ['候選牌未列在可確認的牌形等待'] },
    { seat: '右家', observed: ['聽牌狀態未知', '牌形等待未知'], estimates: ['等 6萬 估計 9.0%', '放槍 估計 1.0%'], evidence: [] },
  ]);
  assert.deepEqual(details.reasons, ['可推進手牌', '公開資料不足，整體放槍未確認']);
});

test('native next-round strategy shows the tracked streak after observable results only', () => {
  const next = { nextMode: 'defense', nextReason: '本人勝局，維持防守', nextWinningStreak: 1, styleName: '均衡',
    requestedStyle: '進攻' };
  assert.equal(describeNextStrategy(next, { selfResult: 'win' }),
    '下局偏防守 · 本人勝局，維持防守 · 連勝 1 · 下一手使用「進攻」');
  assert.doesNotMatch(describeNextStrategy(next, { outcome: 'win', selfResult: null, netDelta: null }), /連勝/u);
  assert.doesNotMatch(describeNextStrategy(next, null), /連勝/u);
  assert.match(describeNextStrategy({ ...next, nextWinningStreak: 0 }, { outcome: 'draw' }), /連勝 0/u);
});

test('native capture distinguishes undetected tables, partial table reads, and stalled capture', () => {
  const live = { status: 'live', foreground: true, observation: 'unknown' };
  assert.deepEqual(describeCapture(live), {
    label: '畫面擷取中 · 牌桌尚未辨識', waiting: '等待辨識牌桌後開始分析。',
    hint: '確認預覽包含完整牌桌和下方手牌。若畫面被裁切，請重新框選。',
  });
  const table = { ...live, observation: 'table' };
  assert.deepEqual(describeCapture(table), {
    label: '已定位牌桌 · 目標在前景', waiting: '已定位牌桌，等待確認輪次。',
  });
  assert.match(describeCapture({ ...table, turn: { selfSeat: 'bottom', activeSeat: 'left' } }).waiting, /輪到左家/u);
  assert.equal(describeCapture({ ...table, turn: { selfSeat: 'bottom', activeSeat: 'bottom' } }).waiting,
    '目前輪到你，等待確認可出牌。');
  assert.equal(describeCapture({ ...live, observation: 'settlement' }).label, '畫面擷取中 · 結算畫面');
  assert.equal(describeCapture({ status: 'blocked', blocked: 'window-hidden-or-minimized' }).label, '視窗已隱藏或最小化');
  assert.deepEqual(describeCapture({ status: 'reconnecting' }), {
    label: '面板連線中斷 · 正在重連', waiting: '收到新的牌桌畫面後會繼續分析。',
  });
});

test('native evidence shows readable versus seen tiles and preserves confirmed empty rivers', () => {
  assert.deepEqual(describeBoardEvidence(null), { remaining: '未知', hand: '未知', rivers: '未知' });
  assert.deepEqual(describeBoardEvidence({ remainingTiles: 27, hand: { read: 8, seen: 10 }, rivers: [
    { position: 'bottom', coverage: { read: 0, seen: 0, partial: false } },
    { position: 'left', coverage: { read: 2, seen: 2, partial: true } },
    { position: 'top', coverage: null },
    { position: 'right', coverage: { read: 3, seen: 4, partial: false } },
  ] }), { remaining: '27 張', hand: '8/10 張', rivers: '我 0 張 · 左家 已辨識 2 張 · 對家 未知 · 右家 3/4 張' });
});

test('live timeline distinguishes observed discards, partial river evidence and an incomplete opening', () => {
  const format = tile => ({ '2m': '二萬', '5p': '五筒' })[tile];
  assert.deepEqual(describeLiveEvent({ type: 'round-start', roundId: 'round-2', historyComplete: false }, format), {
    label: '開始追蹤第 2 局', detail: '從當下可見牌桌開始，先前出牌順序未知',
  });
  assert.deepEqual(describeLiveEvent({ type: 'discard', position: 'left', tile: '2m', evidence: 'river',
    ordering: 'unknown', refinement: true }, format), {
    label: '左家捨牌 二萬（補辨識）', detail: '牌河辨識 · 順序未確認',
  });
  assert.deepEqual(describeLiveEvent({ type: 'river-evidence', position: 'top', knownCount: 2, tiles: ['2m', '5p'] }, format), {
    label: '對家牌河辨識 2 張', detail: '二萬、五筒',
  });
  assert.match(describeLiveEvent({ type: 'capture', status: 'unrecognized' }, format).label, /等待辨識牌桌/u);
  assert.equal(describeLiveEvent({ type: 'capture', status: 'blocked', reason: 'window-hidden-or-minimized' }, format).label, '視窗已隱藏或最小化');
  assert.equal(describeLiveEvent({ type: 'gap', status: 'open' }, format).label, '牌局資料有缺口');
  assert.deepEqual(describeLiveEvent({ type: 'settlement', outcome: 'draw', netDelta: 0 }, format), {
    label: '本局流局', detail: '本人 0',
  });
});
