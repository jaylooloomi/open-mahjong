import { evaluateHandShape } from '../shared/rules-tw16.mjs';
import { evaluateCallEvidence } from '../shared/study-calls.mjs';

// Page numbers refer to the original PDFs. The summaries describe applicability,
// not odds or permission to remove a legal discard from the candidate list.
const teaching = [
  ['shape-tatsu', '牌支的組合', 'e7898ce694afe79a84e7b584e59088-1.pdf', 'e73997a80b7a9182b38c7c517ce66695449c6d73a29c7238a40d1906f28a8685', [1, 2, 3, 4, 5, 6, 7], '可辨的牌面及同花色順序', '按雙頭、站壁、中洞、對子和重疊搭型比較保留形狀。'],
  ['reading-discard', '出牌刪除公式', 'e587bae7898ce588aae999a4e585ace5bc8f.pdf', 'cb947a50036a2b92eaefef768d282016c4b61eea666a54eaa26508c53082db08', [1, 2, 3], '已確認的座位、牌面與捨牌次序', '依作者的通常打法假設評估同花色搭型，仍容許反例。'],
  ['reading-chow', '吃牌刪除公式', 'e59083e7898ce588aae999a4e585ace5bc8f.pdf', '72a43407619e4fdb2115a73f03877357d457f3f84ff6015e33061e614cf7330e', [1, 2, 3, 4, 5, 6, 7], '已確認的吃牌、用掉的兩張牌與被吃的牌', '依確認的搭型判讀；只看見完成的順子時無法區分吃法。'],
  ['reading-pung', '碰牌刪除公式', 'e7a2b0e7898ce588aae999a4e585ace5bc8f.pdf', 'd06b042ad79a1bda64dfab1c9a2c667aeae86ed553bd76909ee1a1691e31d9f3', [1, 2], '已確認的碰牌、座位與碰的牌面', '作者對保留搭型的假設是推論，不能當作確定的安全牌。'],
  ['reading-pass-chow', '過牌刪除公式', 'e9818ee7898ce588aae999a4e585ace5bc8f.pdf', '2c12e3477891367dc278445776e6a1ea047316526ccd5d1975be7a2aec5852e5', [1], '完整的上家捨牌、下家是否吃牌與動作時序', '指下家沒有吃牌；遮擋、跳轉或其他人優先叫牌時保留未知。'],
  ['reading-ready-discard', '已聽出牌刪除公式', 'e5b7b2e881bde587bae7898ce588aae999a4e585ace5bc8f.pdf', '9b49a699d6d65d1c85c79a31756989646f07a806a8c68735c8717bdc794f942d', [1, 2], '已確認的聽牌證據與之後的捨牌', '聽牌時間或先後不清楚時不使用。'],
  ['reading-ready-pass', '已聽過牌刪除公式', 'e5b7b2e881bde9818ee7898ce588aae999a4e585ace5bc8f.pdf', '5715d4be941770056845775e6d93a9d910ed452d665e4cca9686d4a99bb1be0e', [1, 2], '已確認聽牌、合法胡牌時機、未胡牌及動作順序', '假設不等同於平台的過水狀態，也不能推斷玩家曾能胡牌。'],
  ['reading-gap', '中洞炸彈公式', 'e4b8ade6b49ee782b8e5bd88e585ace5bc8f.pdf', '84d58ff64564b5c516746a6cc4326665d8118d92fef1f7d072c318089cf7a429', [1, 2, 3, 4, 5], '座位、牌面與確認的捨牌或鳴牌', '只影響特定中洞搭的推論，不代表該牌的所有成牌方式都已排除。'],
  ['reading-interval', '中間段落刪除公式', 'e4b8ade99693e6aeb5e890bde588aae999a4e585ace5bc8f.pdf', '7845be59b42e7c0f2c9414a13ec007d4baab4827f83a9b47367bb9c63fcd10a0', [1, 2, 3, 4, 5], '同花色且來源不同的兩個已確認動作', '比較兩端之間的牌型，部分牌仍取決於中洞假設。'],
  ['reading-paired-discard', '出出刪除表', 'e587bae587bae588aae999a4e8a1a8.pdf', 'fbae39a29ca82627c06a84b1c6b642a6b587a5a27b0d839886b0b7af3dd77188', [1, 2, 3], '同一座位已確認的兩張不同同花色捨牌', '是出牌與中段策略的整理；不能與來源規則重複權重。'],
  ['reading-related-line', '投手捕手刪除公式', 'e68a95e6898be68d95e6898be588aae999a4e585ace5bc8f.pdf', '683c9e717ab822ebf5999b626d630a12c9e3a2115d04a3633e31c37d8cceefb1', [1, 2], '已確認的過牌或已聽動作，以及同路且涵蓋該中洞的其他動作', '兩類證據缺一時保留未知。'],
  ['reading-other-patterns', '其他刪除公式', 'a10e7acace58d81e7af80-e585b6e4bb96e585ace5bc8f-e8a487e8a3bd.pdf', 'f5846721f3a9eb399320f365fe117a7736098618a4c56804dc0c0010587de975', [1, 2, 3, 4], '可核對的拆搭順序、摸打／抽打或已見牌張', '各特殊情境另有例外，影片無法辨出的行動保持未知。'],
];

export const TEACHING_RULES = Object.freeze(Object.fromEntries(teaching.map(
  ([id, title, file, sha256, pages, appliesWhen, scope]) => {
    const implementation = id === 'shape-tatsu' ? 'ranking' :
      (id === 'reading-discard' ? 'evidence-only' : 'reference-only');
    return [id, Object.freeze({ id, title, file, sha256, pages: Object.freeze(pages), appliesWhen, scope, implementation })];
  },
)));

const gameSofaGuide = 'https://www.gamesofa.com/mj/?op=rule_guide';
export const TABLE_RULES = Object.freeze({
  'normal-win': `${gameSofaGuide}&t=1&topic=j`,
  'turn-restrictions': `${gameSofaGuide}&t=1&topic=j`,
  'call-provenance': `${gameSofaGuide}&t=2e&topic=j`,
  'passed-win': `${gameSofaGuide}&t=2j&topic=j`,
  flowers: `${gameSofaGuide}&topic=k`,
});

const turnOrder = ['bottom', 'right', 'top', 'left'];
const clockwiseTurnOrder = ['bottom', 'left', 'top', 'right'];
const callUsingDiscard = new Set(['chi', 'pon', 'discard-kong']);

export function nextSeatOf(position, direction) {
  const order = direction === 'clockwise' ? clockwiseTurnOrder : turnOrder;
  const index = order.indexOf(position);
  return index === -1 ? null : order[(index + 1) % order.length];
}

export function evaluatePhaseTwoCall(input) {
  const checked = evaluateCallEvidence(input);
  if (checked.status === 'invalid') return checked;
  const { type, actorSeat, discardedBy, remainingTiles, precedingAction, passedPung } = input ?? {};
  if (type === 'discard-kong' && typeof actorSeat === 'string' && nextSeatOf(discardedBy) === actorSeat) {
    return { status: 'invalid', reason: 'previous-seat-kong', explanation: '神來也的上家捨牌不能明槓。' };
  }
  if (callUsingDiscard.has(type) && Number.isSafeInteger(remainingTiles) && remainingTiles <= 3) {
    return { status: 'invalid', reason: 'final-three-tiles', explanation: '剩下最後三張時不能吃、碰或明槓。' };
  }
  if ((type === 'concealed-kong' || type === 'added-kong') && ['chi', 'pon'].includes(precedingAction)) {
    return { status: 'invalid', reason: 'consecutive-call-kong', explanation: '吃或碰之後不能接著開槓。' };
  }
  if (type === 'pon' && passedPung === true) {
    return { status: 'invalid', reason: 'passed-pung', explanation: '同一巡過水碰後不能再碰。' };
  }
  if ((callUsingDiscard.has(type) && (remainingTiles == null || (type === 'pon' && passedPung == null))) ||
      (['concealed-kong', 'added-kong'].includes(type) && precedingAction == null)) {
    return { status: 'unknown', reason: 'missing-table-context', explanation: '牌組來源需連同當巡限制判定。' };
  }
  return checked;
}

export function evaluatePhaseTwoWin({ concealed, melds, passedWin, fromDiscard, discardKongDrawAfterReady = false }) {
  if (passedWin === true) return { status: 'invalid', reason: 'passed-win' };
  if (fromDiscard === false && discardKongDrawAfterReady === true) {
    return { status: 'invalid', reason: 'discard-kong-draw-after-ready' };
  }
  const shape = evaluateHandShape({ concealed, melds });
  if (shape.status !== 'valid') return shape;
  if (passedWin !== false || typeof fromDiscard !== 'boolean') return { status: 'unknown', reason: 'missing-win-context' };
  return shape;
}

export function evaluatePhaseTwoDiscard(slot, turn) {
  if (slot.tile === null) return { status: 'unknown', reason: '牌面未辨明。' };
  if (turn.declaredTenpai === true) {
    if (typeof turn.drawnSlotId !== 'string') return { status: 'unknown', reason: '已宣告聽牌，摸牌位置尚未確認。' };
    return slot.id === turn.drawnSlotId
      ? { status: 'valid' } : { status: 'invalid', reason: '宣告聽牌後不得更換手牌。' };
  }
  const uncertainCall = typeof turn.precedingCallUnknownReason === 'string' && turn.precedingCallUnknownReason.trim()
    ? { status: 'unknown', reason: turn.precedingCallUnknownReason } : null;
  const call = turn.precedingCall;
  if (call?.type !== 'chi' && call?.type !== 'pon') return uncertainCall ?? { status: 'valid' };
  if (call.claimedTile == null) return { status: 'unknown', reason: '被吃碰的牌面尚未確認。' };
  if (slot.tile === call.claimedTile) return { status: 'invalid', reason: '吃碰後不得立刻打出同牌。' };
  if (call.type === 'pon') return { status: 'valid' };
  if (!Array.isArray(call.handTiles) || call.handTiles.length !== 2 || call.handTiles.some(tile => tile == null)) {
    return { status: 'unknown', reason: '吃牌使用的牌尚未確認，無法判定是否為同絡牌。' };
  }
  const [smaller, larger] = call.handTiles.map(tile => Number(tile[0])).sort((a, b) => a - b);
  const rank = Number(call.claimedTile[0]);
  const alternate = rank === smaller - 1 ? larger + 1 : (rank === larger + 1 ? smaller - 1 : null);
  return alternate !== null && slot.tile === `${alternate}${call.claimedTile[1]}`
    ? { status: 'invalid', reason: '吃牌後不得立刻打出同絡牌。' } : { status: 'valid' };
}

export function needsFlowerReplacement(tile) {
  if (tile == null) return null;
  return /^[春夏秋冬梅蘭菊竹]$/u.test(tile);
}
