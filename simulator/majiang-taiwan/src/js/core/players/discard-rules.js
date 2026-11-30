import { CLAIM } from "../../../config.js";

const chowTypes = [CLAIM.CHOW1, CLAIM.CHOW2, CLAIM.CHOW3];

function sameSuit(a, b) {
  return a >= 0 && b >= 0 && a < 27 && b < 27 && Math.floor(a / 9) === Math.floor(b / 9);
}

function blockedDiscardsAfterClaim(face, type) {
  if (type === CLAIM.PUNG || type === CLAIM.CHOW2) return new Set([face]);
  if (type !== CLAIM.CHOW1 && type !== CLAIM.CHOW3) return new Set();
  const alternate = face + (type === CLAIM.CHOW1 ? 3 : -3);
  return sameSuit(face, alternate) ? new Set([face, alternate]) : new Set([face]);
}

function exposedKongReason({ upstream, tilesRemaining, declaredReady }) {
  if (declaredReady) return "已宣告聽牌，不能用別人打出的牌明槓";
  if (tilesRemaining <= 3) return "牌牆剩三張以內，不能明槓";
  if (upstream) return "上家打出的牌不能明槓";
  return "";
}

function legalDiscardMelds(hand, face, { upstream, tilesRemaining, passedPung, declaredReady }) {
  const legal = new Set();
  if (declaredReady || tilesRemaining <= 3) return legal;

  const copies = hand.filter(tile => tile === face).length;
  if (copies >= 2 && !passedPung && hand.some(tile => tile !== face)) legal.add(CLAIM.PUNG);
  if (!upstream && copies === 3) legal.add(CLAIM.KONG);
  if (!upstream || face >= 27) return legal;

  for (const [index, type] of chowTypes.entries()) {
    const first = face - index;
    const needed = [first, first + 1, first + 2].filter(tile => tile !== face);
    if (!needed.every(tile => sameSuit(tile, face) && hand.includes(tile))) continue;

    const blocked = blockedDiscardsAfterClaim(face, type);
    const remaining = hand.slice();
    for (const tile of needed) remaining.splice(remaining.indexOf(tile), 1);
    if (remaining.some(tile => !blocked.has(tile))) legal.add(type);
  }
  return legal;
}

export { chowTypes, blockedDiscardsAfterClaim, exposedKongReason, legalDiscardMelds };
