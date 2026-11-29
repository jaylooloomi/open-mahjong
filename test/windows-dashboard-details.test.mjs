import assert from 'node:assert/strict';
import test from 'node:test';
import { describeCandidateDetails, describeNextStrategy } from '../web/windows/dashboard.mjs';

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
