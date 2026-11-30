import { practiceRiverSlots, readPracticeRiver, restorePracticeDrawRiver } from './practice-board.mjs';

const samePrefix = (known, seen) => known.every((entry, index) => entry.tile === seen[index]);

function movingDiscard(tiles, board, previous, position) {
  if (!position) return null;
  const scale = board.width / 784;
  const close = (a, b) => Math.abs(a.x - b.x) < 4 * scale && Math.abs(a.y - b.y) < 5 * scale;
  const candidates = [previous.length + 1, previous.length].filter(count => count > 0).flatMap(count => {
    const slots = practiceRiverSlots(board, count);
    const target = slots.pop();
    const aligned = slots.filter(bounds => tiles.some(tile => close(tile.bounds, bounds))).length;
    if (slots.length && aligned < Math.ceil(slots.length * 0.62)) return [];
    const lastSlot = slots.at(-1);
    const tailAnchored = Boolean(lastSlot && tiles.some(tile => tile.tile === previous[slots.length - 1]?.tile && close(tile.bounds, lastSlot)));
    return tiles.flatMap(({ bounds, tile }) => {
      if (!tile || slots.some(slot => close(bounds, slot))) return [];
      const dx = (bounds.x - target.x) / scale;
      const dy = (bounds.y - target.y) / scale;
      const vertical = Math.abs(dx) < 5 && (position === 'bottom' && dy > 7 || position === 'top' && dy < -7);
      const horizontal = Math.abs(dy) < 5 && (position === 'right' && dx > 7 || position === 'left' && dx < -7);
      return vertical || horizontal ? [{ tile, bounds, position, count, aligned, tailAnchored }] : [];
    });
  }).sort((a, b) => b.aligned - a.aligned);
  if (!candidates.length || candidates[1]?.aligned === candidates[0].aligned) return null;
  return candidates[0];
}

function hasIndependentFlight(flight, board, previousCount) {
  if (!flight.bounds) return false;
  const { x, y, width, height } = flight.bounds;
  const scale = board.width / 784;
  const possibleSlots = [...practiceRiverSlots(board, previousCount), ...practiceRiverSlots(board, flight.count)];
  // A top or bottom tile can visibly cross a whole earlier row. Its contour
  // is separate as long as its own upper edge is displaced from every row.
  if (flight.position === 'top' || flight.position === 'bottom') {
    return possibleSlots.every(slot => Math.abs(y - slot.y) > 5 * scale);
  }
  const clearance = 2 * scale;
  return !possibleSlots.some(slot => x < slot.x + slot.width + clearance && x + width + clearance > slot.x &&
    y < slot.y + slot.height + clearance && y + height + clearance > slot.y);
}

function matchesDrawRiverPrefix(tiles, river) {
  if (!river.length || tiles.length < river.length || tiles.length > river.length + 1) return false;
  const visiblePrefix = tiles.slice(0, river.length);
  // Score text can cover a face within a geometrically aligned row. Require
  // the last old face, a mostly legible prefix, and agreement at every slot
  // still legible before accepting the newly visible tail.
  return visiblePrefix.at(-1).tile === river.at(-1).tile &&
    visiblePrefix.filter(({ tile }) => tile !== null).length >= Math.ceil(river.length * 0.8) &&
    visiblePrefix.every(({ tile }, index) => tile === null || tile === river[index].tile);
}

export function createPracticeRiverTracker(readRiver = readPracticeRiver) {
  let river = null;
  let pending = null;
  let provisional = false;
  let priorFrame = null;
  let history = [];
  let historyComplete = false;

  function record(entry) {
    if (entry.position) history.push({ ...entry });
    else historyComplete = false;
  }

  function confirmPendingFlight() {
    if (provisional && !pending.recorded) record({ tile: pending.tile, position: pending.position });
  }

  return {
    reset() {
      river = null;
      pending = null;
      provisional = false;
      priorFrame = null;
      history = [];
      historyComplete = true;
    },
    observe(frame, board, activeSeat, { drawOverlay = false } = {}) {
      const { tiles, settled: painted, aligned, findFlight } = readRiver(drawOverlay ? restorePracticeDrawRiver(frame, board) : frame, board);
      const historyBefore = history.length;
      const time = frame.observedAtMs;
      const geometry = [board.x, board.y, board.width, board.height].join(',');
      const recent = Number.isFinite(time) && Number.isFinite(priorFrame?.time) && time >= priorFrame.time &&
        time - priorFrame.time <= 550 && priorFrame.geometry === geometry;
      if (pending && (pending.geometry !== geometry || Number.isFinite(time) && Number.isFinite(pending.time) &&
          (time < pending.time || time - pending.time > 800))) {
        if (provisional) river.pop();
        pending = null;
        provisional = false;
      }
      // A passing tile can hide more than one stationary slot at once. With
      // a recent independently witnessed flight, don't turn the centered
      // subset into a river change. A single claimed tail may disappear.
      const overlappingFlight = Boolean(painted && recent && (painted.length < (river?.length ?? 0) - 1 ||
        pending && activeSeat === pending.position && painted.length < pending.count - 1));
      const settled = overlappingFlight ? null : painted;
      if (river === null) {
        if (settled?.length === 0) river = [];
        else if (settled) {
          river = settled.map(tile => ({ tile, position: null }));
          historyComplete = false;
        }
      }
      let animation = null;
      const coveredDrawGrid = drawOverlay && aligned && settled === null && river !== null &&
        matchesDrawRiverPrefix(tiles, river);
      if (coveredDrawGrid && tiles.length === river.length + 1 && tiles.at(-1).tile &&
          activeSeat && recent && activeSeat === priorFrame.activeSeat && priorFrame.riverWasVisible) {
        confirmPendingFlight();
        const entry = { tile: tiles.at(-1).tile, position: activeSeat };
        river.push(entry);
        record(entry);
        pending = null;
        provisional = false;
      } else if (river !== null && settled === null && !overlappingFlight && !coveredDrawGrid) {
        const count = river.length;
        const raw = movingDiscard(tiles, board, river, activeSeat);
        const flight = raw?.count === count + 1 && raw.aligned === count ? raw :
          (activeSeat && findFlight?.(activeSeat, [count + 1, count].filter(Boolean), river)) || raw;
        if (flight) {
          if (flight.count === count + 1 && (flight.aligned === count ||
              count >= 3 && flight.aligned === count - 1 && flight.tailAnchored) &&
              (!provisional || pending.recorded || flight.tailAnchored)) {
            // A witnessed flight can survive a short interval without a
            // settled frame, including when the next discard shifts the grid.
            confirmPendingFlight();
            const entry = { tile: flight.tile, position: flight.position };
            river.push(entry);
            // A crossing can expose an older card at the new ray. Only a
            // physically separate tile can enter history before landing.
            const recorded = hasIndependentFlight(flight, board, count);
            if (recorded) record(entry);
            pending = { ...flight, geometry, time, recorded };
            provisional = true;
          } else if (!provisional && !(flight.count === count && river.at(-1)?.tile === flight.tile)) {
            pending = { ...flight, geometry, time };
          }
          animation = { tile: flight.tile, position: flight.position };
        }
      }
      if (river !== null && settled !== null) {
        const common = Math.min(river.length, settled.length);
        const prefix = river.slice(0, common);
        const unchangedPrefix = samePrefix(prefix, settled);
        const append = settled.length === river.length + 1 && unchangedPrefix;
        const replacement = settled.length > 0 && settled.length === river.length && !unchangedPrefix &&
          samePrefix(prefix.slice(0, -1), settled);
        if (provisional && unchangedPrefix && settled.length >= river.length) {
          confirmPendingFlight();
          provisional = false;
          pending = null;
        }
        if (append || replacement) {
          const tile = settled.at(-1);
          const flightSeat = pending?.tile === tile && pending.count === settled.length ? pending.position : null;
          // One new tail tile under the same active nameplate supports the
          // actor even if the flight starts outside the visible felt.
          const heldSeat = activeSeat && priorFrame?.activeSeat === activeSeat && priorFrame.riverWasVisible && recent
            ? activeSeat : null;
          const entry = { tile, position: flightSeat ?? heldSeat };
          if (replacement) river[river.length - 1] = entry;
          else river.push(entry);
          record(entry);
          pending = null;
          provisional = false;
        } else if (unchangedPrefix && settled.length === river.length - 1) {
          // The simulator removes the latest tile when another seat calls.
          if (!provisional || activeSeat && activeSeat !== pending.position) {
            river.pop();
            pending = null;
            provisional = false;
          }
        } else if (!unchangedPrefix || settled.length !== river.length) {
          // A large jump may include intervening calls. Retain only the
          // independently re-observed common part of the original prefix.
          const mismatch = prefix.findIndex((entry, index) => entry.tile !== settled[index]);
          const keep = mismatch < 0 ? common : mismatch;
          river = [...river.slice(0, keep), ...settled.slice(keep).map(tile => ({ tile, position: null }))];
          historyComplete = false;
          pending = null;
          provisional = false;
        }
      }
      priorFrame = { time, geometry, activeSeat, riverWasVisible: settled !== null || tiles.length > 0 };
      const partialOrdered = settled !== null && river?.length === settled.length ? river.map(entry => ({ ...entry })) : null;
      const ordered = partialOrdered?.every(entry => entry.position !== null) ? partialOrdered : null;
      if (drawOverlay && settled === null && historyBefore === history.length && !provisional &&
          !(coveredDrawGrid && tiles.length === river.length)) historyComplete = false;
      return { faces: settled, ordered, partialOrdered, animation,
        history: history.map(entry => ({ ...entry })), historyComplete: historyComplete && (!provisional || pending.recorded) };
    },
  };
}
