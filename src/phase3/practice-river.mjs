import { readPracticeRiver } from './practice-board.mjs';

const samePrefix = (known, seen) => known.every((entry, index) => entry.tile === seen[index]);

function movingDiscard(tiles, board) {
  const scale = board.width / 784;
  const columns = 21;
  const rows = Math.ceil(tiles.length / columns);
  const location = tiles.length - 1;
  const row = Math.floor(location / columns);
  const rowLength = Math.min(columns, tiles.length - row * columns);
  const expectedX = board.x + (392 + (rowLength - 1) * 28.6 / 2) * scale;
  const expectedY = board.y + (84 + (row + 0.5) * 616 / rows) * scale;
  const moving = tiles.flatMap(({ bounds, tile }) => {
    if (!tile) return [];
    const dx = (bounds.x + bounds.width / 2 - expectedX) / scale;
    const dy = (bounds.y + bounds.height / 2 - expectedY) / scale;
    if (Math.abs(dx) < 13 && Math.abs(dy) > 13) return [{ tile, position: dy > 0 ? 'bottom' : 'top' }];
    if (Math.abs(dy) < 9 && dx > 16) return [{ tile, position: 'right' }];
    // A left-seat discard crosses existing tiles. Requiring the left boundary
    // of this row keeps stationary tiles from qualifying as the moving one.
    if (Math.abs(dy) < 9 && dx < -((rowLength - 1) * 28.6 + 12)) return [{ tile, position: 'left' }];
    return [];
  });
  return moving.length === 1 ? moving[0] : null;
}

export function createPracticeRiverTracker(readRiver = readPracticeRiver) {
  let river = null;
  let pending = null;

  return {
    reset() {
      river = null;
      pending = null;
    },
    observe(frame, board, activeSeat) {
      const { tiles, settled } = readRiver(frame, board);
      if (river === null) {
        if (settled?.length === 0) river = [];
        else if (settled) river = settled.map(tile => ({ tile, position: null }));
      }
      let animation = null;
      if (river !== null && tiles.length === river.length + 1 && settled === null) {
        const flight = movingDiscard(tiles, board);
        if (flight && flight.position === activeSeat) {
          pending = flight;
          animation = flight;
        }
      }
      if (river !== null && settled !== null && samePrefix(river.slice(0, settled.length), settled)) {
        if (settled.length === river.length + 1) {
          const tile = settled.at(-1);
          const position = pending?.tile === tile ? pending.position : null;
          river.push({ tile, position });
          pending = null;
        } else if (settled.length < river.length) {
          // A claimed discard can disappear. Keep the remaining visual row;
          // Phase Two retains the earlier discard event in the history.
          if (settled.length === river.length - 1) river.pop();
          pending = null;
        }
      } else if (river !== null && settled && settled.length > 0) {
        // Rejoining or dropping frames breaks the ordering proof.
        river = settled.map(tile => ({ tile, position: null }));
        pending = null;
      }
      const ordered = settled !== null && river?.length === settled.length && river.every(entry => entry.position !== null)
        ? river.map(entry => ({ ...entry })) : null;
      return { faces: settled, ordered, animation };
    },
  };
}
