const COUNTERCLOCKWISE = ['bottom', 'right', 'top', 'left'];
const CLOCKWISE = ['bottom', 'left', 'top', 'right'];
const seatNumber = value => Number.isInteger(value) && value >= 0 && value < 4 ? value : null;
const handFace = tile => {
  const face = tile?.getTileFace?.();
  return Number.isInteger(face) && face >= 0 && face < 34 ? face : null;
};
const sortFaces = faces => faces.sort((a, b) => (a ?? Infinity) - (b ?? Infinity));

function locateSeat(player, positions) {
  const id = seatNumber(player?.id);
  return { id, wind: seatNumber(player?.wind), position: id === null ? null : positions[id] };
}

function describeMeld(group, winnerId, players, positions) {
  const tiles = sortFaces(group.map(handFace));
  const claimed = group.find(tile => {
    const from = seatNumber(tile?.getFrom?.());
    return from !== null && from !== winnerId;
  });
  const from = seatNumber(claimed?.getFrom?.());
  const origin = locateSeat(players.find(player => player?.id === from), positions);
  const matching = tiles[0] !== null && tiles.every(face => face === tiles[0]);
  let kind = 'unknown';
  if (tiles.length === 4 && matching) {
    if (group.every(tile => tile?.isConcealed?.())) kind = 'concealed-kong';
    else if (group.some(tile => tile?.getAttribute?.('meld') != null)) kind = 'added-kong';
    else if (from !== null) kind = 'exposed-kong';
  } else if (tiles.length === 3) {
    if (matching) kind = 'pung';
    else if (tiles[2] !== null && tiles[2] < 27 && Math.floor(tiles[0] / 9) === Math.floor(tiles[2] / 9) &&
        tiles[1] === tiles[0] + 1 && tiles[2] === tiles[1] + 1) kind = 'chow';
  }
  return { kind, tiles, from, fromWind: origin.wind, fromPosition: from === null ? null : positions[from], claimedTile: handFace(claimed) };
}

/** Snapshot the winner's actual rack before a claimed win affects the scoring groups. */
function createHandResult(player, players, { tile, kind = 'unknown', from = null, reason = 'unknown', direction } = {}) {
  const positions = direction === 'clockwise' ? CLOCKWISE : COUNTERCLOCKWISE;
  const winner = locateSeat(player, positions);
  const seat = seatNumber(from);
  const source = locateSeat(players.find(candidate => candidate?.id === seat), positions);
  const available = player?.getAvailableTiles?.();
  const rack = Array.isArray(available) ? available.slice() : null;
  const winningIndex = kind === 'self-draw' ? rack?.indexOf(tile) ?? -1 : -1;
  const winningTile = kind === 'self-draw' && winningIndex < 0 ? null : handFace(tile);
  if (winningIndex >= 0) rack.splice(winningIndex, 1);
  const flowers = Array.isArray(player?.bonus) ? sortFaces(player.bonus.map(face =>
    Number.isInteger(face) && face >= 34 && face <= 41 ? face : null)) : null;
  const melds = Array.isArray(player?.locked) ? player.locked.filter(group => !group.winning)
    .map(group => describeMeld(group, winner.id, players, positions)) : null;

  return { winner, winningTile, source: { kind, seat, wind: source.wind, position: seat === null ? null : positions[seat] },
    reason: winningTile === null ? 'unknown' : reason,
    concealed: rack ? sortFaces(rack.map(handFace)) : null, melds, flowers };
}

export { createHandResult };
