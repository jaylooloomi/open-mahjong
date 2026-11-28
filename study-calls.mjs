const turnOrder = ['bottom', 'right', 'top', 'left'];
const tileCode = /^(?:[1-9][mps]|[ESWNCFP])$/u;

const calls = {
  chi: { handCount: 2, usesDiscard: true, name: '吃' },
  pon: { handCount: 2, usesDiscard: true, name: '碰' },
  'discard-kong': { handCount: 3, usesDiscard: true, name: '明槓' },
  'concealed-kong': { handCount: 4, usesDiscard: false, name: '暗槓' },
  'added-kong': { handCount: 1, usesDiscard: false, name: '加槓' },
};

const explanations = {
  chi: '上家的捨牌與手中兩張同花色的數牌組成順子，符合吃牌的來源與牌組。',
  pon: '其他玩家的一張捨牌與手中的兩張同牌組成刻子，符合碰牌的來源與牌組。',
  'discard-kong': '其他玩家的一張捨牌與手中的三張同牌組成四張同牌，符合明槓的來源與牌組。',
  'concealed-kong': '手中的四張牌相同，沒有使用其他玩家的捨牌，符合暗槓的牌組。',
  'added-kong': '手中的一張牌與已宣告的碰牌刻子相同，組成四張同牌，符合加槓的牌組。',
};

function result(status, reason, explanation) {
  return { status, reason, explanation };
}

function unknown() {
  return result('unknown', 'missing-evidence', '牌面或座位資料不完整，無法核對這個動作的基本條件。');
}

function known(tile) {
  return tile !== null && tile !== undefined;
}

function validTile(tile) {
  return typeof tile === 'string' && tileCode.test(tile);
}

function canBeSequence(tiles) {
  if (!tiles.length) return true;
  if (tiles.some(tile => tile.length !== 2 || tile[1] !== tiles[0][1])) return false;
  const ranks = tiles.map(tile => Number(tile[0]));
  return new Set(ranks).size === ranks.length && Math.max(...ranks) - Math.min(...ranks) <= 2;
}

// handTiles represents only the tiles selected for the call, not the full hand.
// This exercise checks the group and its source. Turn timing and priority are separate.
export function evaluateCallEvidence(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return result('invalid', 'invalid-input', '動作練習需要一組可核對的欄位。');
  }
  const { type, actorSeat, discardedBy, discardedTile, handTiles, priorPon } = input;
  if (!known(type)) return unknown();
  if (typeof type !== 'string' || !Object.hasOwn(calls, type)) {
    return result('invalid', 'invalid-call-type', '動作類型超出這組基本練習的範圍。');
  }
  const rule = calls[type];

  if ((known(actorSeat) && !turnOrder.includes(actorSeat)) ||
    (known(discardedBy) && !turnOrder.includes(discardedBy))) {
    return result('invalid', 'invalid-seat', '座位資料不是牌桌的四個座位之一。');
  }
  if (!rule.usesDiscard && (known(discardedBy) || known(discardedTile))) {
    return result('invalid', 'unexpected-discard', rule.name + '使用自己手中的牌，不能以其他玩家的捨牌補成。');
  }
  if (rule.usesDiscard && known(actorSeat) && known(discardedBy)) {
    if (actorSeat === discardedBy) return result('invalid', 'own-discard', rule.name + '必須使用另一位玩家的捨牌。');
    const previous = turnOrder[(turnOrder.indexOf(actorSeat) + turnOrder.length - 1) % turnOrder.length];
    if (type === 'chi' && discardedBy !== previous) {
      return result('invalid', 'not-previous-seat', '吃牌只能使用上家的捨牌。');
    }
  }

  if (known(handTiles) && (!Array.isArray(handTiles) || handTiles.length !== rule.handCount)) {
    return result('invalid', 'hand-tile-count', rule.name + '需要手中選出的 ' + rule.handCount + ' 張牌。');
  }
  if (type === 'added-kong' && known(priorPon) && (!Array.isArray(priorPon) || priorPon.length !== 3)) {
    return result('invalid', 'invalid-prior-pon', '加槓需要已宣告的三張碰牌。');
  }
  const tiles = [...(handTiles ?? [])];
  if (rule.usesDiscard) tiles.push(discardedTile);
  if (type === 'added-kong') tiles.push(...(priorPon ?? []));
  const visible = tiles.filter(known);
  if (!visible.every(validTile)) return result('invalid', 'invalid-tile', '可見牌面含有無法使用的牌碼。');
  if (type === 'chi' ? !canBeSequence(visible) : new Set(visible).size > 1) {
    const group = type === 'chi' ? '無法組成同花色連號的順子' : '牌面不同，無法組成所需的同牌組';
    return result('invalid', 'invalid-group', rule.name + '的可見牌面' + group + '。');
  }

  if (!known(actorSeat) || !known(handTiles) || visible.length !== tiles.length ||
    (rule.usesDiscard && !known(discardedBy)) || (type === 'added-kong' && !known(priorPon))) {
    return unknown();
  }
  return result('valid', 'basic-evidence-consistent', explanations[type]);
}
