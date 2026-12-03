import { nextSeatOf } from '../phase2/phase2-strategy-rules.mjs';
import { practiceRiverLayouts, practiceRiverSlots, readPracticeRiver, restorePracticeDrawRiver } from './practice-board.mjs';

const samePrefix = (known, seen) => known.every((entry, index) => entry.tile === seen[index]);

function movingDiscard(tiles, board, previous, position) {
  if (!position) return null;
  const scale = board.width / 784;
  const close = (a, b) => Math.abs(a.x - b.x) < 4 * scale && Math.abs(a.y - b.y) < 5 * scale;
  const candidates = [previous.length + 1, previous.length].filter(count => count > 0).flatMap(count =>
    practiceRiverLayouts(count).flatMap(layout => candidatesAt(count, layout)))
    .sort((a, b) => b.aligned - a.aligned);
  if (!candidates.length || candidates[1]?.aligned === candidates[0].aligned) return null;
  return candidates[0];

  function candidatesAt(count, layout) {
    const slots = practiceRiverSlots(board, count, layout);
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
      return vertical || horizontal ? [{ tile, bounds, position, count, aligned, tailAnchored, layout }] : [];
    });
  }
}

function hasIndependentFlight(flight, board, previousCount) {
  if (!flight.bounds) return false;
  const { x, y, width, height } = flight.bounds;
  const scale = board.width / 784;
  const possibleSlots = [...practiceRiverSlots(board, previousCount, flight.layout),
    ...practiceRiverSlots(board, flight.count, flight.layout)];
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

function restoreCoveredPrefix(tiles, river, heldSeat) {
  const beforeTail = tiles.slice(0, -1);
  const tail = tiles.at(-1)?.tile;
  const unchangedTail = tiles.length === river.length && tail === river.at(-1)?.tile;
  if ((!heldSeat && !unchangedTail) || tiles.length < river.length || tiles.length > river.length + 1 || !tail ||
      !beforeTail.at(-1)?.tile || beforeTail.at(-1).tile !== river[beforeTail.length - 1]?.tile ||
      beforeTail.filter(({ tile }) => tile).length < Math.ceil(beforeTail.length * 0.8)) return null;
  if (!beforeTail.every(({ tile, covered }, index) => tile === river[index].tile ||
      tile === null && covered === true && river[index].tile)) return null;
  return tiles.map(({ tile }, index) => tile ?? river[index].tile);
}

function corroboratesPendingLanding(painted, river, pending, provisional) {
  if (!painted || !pending.bounds || painted.length < pending.count ||
      painted[pending.count - 1] !== pending.tile ||
      (!provisional && painted.length !== pending.count) ||
      pending.aligned < pending.count - (pending.tailAnchored ? 2 : 1)) return false;
  return samePrefix(river.slice(0, pending.count - 1), painted);
}

export function createPracticeRiverTracker(readRiver = readPracticeRiver, turnDirection) {
  let river = null;
  let pending = null;
  let provisional = false;
  let priorFrame = null;
  let consumedRackDiscard = null;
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
    reset({ visibleEmptyRiver = false } = {}) {
      river = visibleEmptyRiver ? [] : null;
      pending = null;
      provisional = false;
      priorFrame = null;
      consumedRackDiscard = null;
      history = [];
      historyComplete = true;
    },
    observe(frame, board, activeSeat, {
      drawOverlay = false, observedWall = null, ownRackChange = null, sameVisiblePublicGroups = false, ownDiscardPrompt = false,
    } = {}) {
      const { tiles, settled: rawPainted, aligned, findFlight } = readRiver(drawOverlay ? restorePracticeDrawRiver(frame, board) : frame, board);
      const historyBefore = history.length;
      const time = frame.observedAtMs;
      const geometry = [board.x, board.y, board.width, board.height].join(',');
      const interval = time - priorFrame?.time;
      const sameCapture = Number.isFinite(interval) && interval >= 0 && priorFrame.geometry === geometry;
      const adjacent = sameCapture && interval <= 650;
      const recent = adjacent && interval <= 550;
      const heldSeat = activeSeat && adjacent && activeSeat === priorFrame.activeSeat && priorFrame.riverWasVisible ? activeSeat : null;
      const rackAge = time - ownRackChange?.observedAtMs;
      const rackDiscard = ownRackChange?.kind === 'discard' && Number.isFinite(rackAge) && rackAge >= 0 && rackAge <= 1000 &&
        consumedRackDiscard !== ownRackChange.observedAtMs && (!activeSeat || activeSeat === 'bottom') ? ownRackChange : null;
      if (pending) {
        const age = time - pending.time;
        const invalid = pending.geometry !== geometry || age < 0;
        const corroborated = age > 800 && age <= 1250 && corroboratesPendingLanding(rawPainted, river, pending, provisional);
        if (invalid || age > 800 && !corroborated) {
          // A separated contour was already confirmed and cannot become
          // unknown because an intervening frame failed to show its landing.
          if (provisional && (invalid || !pending.recorded)) river.pop();
          pending = null;
          provisional = false;
        }
      }
      // A call plaque can hide old faces while leaving the new tail readable.
      // A crossing can also look like a shorter centered row. Only accept a
      // single disappearing tile when the previous prefix remains intact.
      const painted = rawPainted ?? (!drawOverlay && aligned && river && recent && priorFrame.riverWasVisible ?
        restoreCoveredPrefix(tiles, river, heldSeat) : null);
      const forwardFromDiscard = recent && priorFrame.fullySettled && priorFrame.turnDiscard &&
        priorFrame.turnDiscard === river?.at(-1) && activeSeat && activeSeat === nextSeatOf(priorFrame.turnDiscard.position, turnDirection);
      const countedWall = Number.isInteger(observedWall) && Number.isInteger(priorFrame?.observedWall);
      const visibleDraw = countedWall && observedWall + 1 === priorFrame.observedWall;
      // A first tile moves half a pitch as the second flies in. Its old
      // geometry can appear empty; a normal draw without a visible group
      // change excludes a claimed tail here.
      const recenteredFirstTile = rawPainted?.length === 0 && river?.length === 1 && interval <= 150 &&
        forwardFromDiscard && visibleDraw && sameVisiblePublicGroups;
      const overlappingFlight = recenteredFirstTile || Boolean(painted && recent && river && (painted.length < river.length - 1 ||
        painted.length === river.length - 1 && !samePrefix(river.slice(0, -1), painted) ||
        pending && activeSeat === pending.position && painted.length < pending.count - 1));
      // The last few pixels of a flight can look like a settled tile with a
      // different face. Keep the previously confirmed contour for this turn
      // until it is actually aligned or another seat acts.
      const inconsistentLanding = Boolean(painted && provisional && pending.recorded && heldSeat === pending.position &&
        painted.length === river.length && painted.at(-1) !== pending.tile && samePrefix(river.slice(0, -1), painted));
      const settled = overlappingFlight || inconsistentLanding ? null : painted;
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
      } else if (river !== null && settled === null && !overlappingFlight && !inconsistentLanding && !coveredDrawGrid) {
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
          // A fast new turn can skip the flight entirely. Require the old
          // actor's independently observed discard during this activation,
          // a fully visible append and a wall draw or unchanged public groups
          // that independently rule out an intervening claim.
          const expectedNextTurn = countedWall ? visibleDraw &&
            (interval <= 125 || interval <= 475 && sameVisiblePublicGroups) :
            interval <= 475 && sameVisiblePublicGroups;
          const nextDrawSeat = append && rawPainted && forwardFromDiscard && expectedNextTurn ? activeSeat : null;
          // A verified local rack change can identify either the local
          // discard or the previous seat's tail immediately before a draw.
          const previousBeforeDraw = append && rawPainted && sameCapture && interval <= 1250 && priorFrame.riverWasVisible &&
            ownRackChange?.kind === 'draw' && activeSeat === 'bottom' && priorFrame.activeSeat !== 'bottom' &&
            !priorFrame.turnDiscard && nextSeatOf(priorFrame.activeSeat, turnDirection) === 'bottom' ? priorFrame.activeSeat : null;
          const localDiscardSeat = rawPainted && adjacent && priorFrame.riverWasVisible && rackDiscard?.tile === tile ? 'bottom' : null;
          // The current own discard prompt can survive a missed opponent cycle.
          // A repeated highlighted own seat alone is not evidence of our discard.
          const continuousSeat = heldSeat === 'bottom' && ownDiscardPrompt ? null : heldSeat;
          const entry = { tile, position: flightSeat ?? previousBeforeDraw ?? localDiscardSeat ?? continuousSeat ?? nextDrawSeat };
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
      const tail = river?.at(-1);
      if (settled && tail?.position === 'bottom' && tail.tile === rackDiscard?.tile) consumedRackDiscard = rackDiscard.observedAtMs;
      const sameActivation = recent && priorFrame.activeSeat === activeSeat && priorFrame.observedWall === observedWall;
      const seatTransition = !activeSeat && recent && priorFrame.activeSeat && settled !== null &&
        sameVisiblePublicGroups && priorFrame.turnDiscard === tail;
      const turnDiscard = seatTransition || activeSeat && tail?.position === activeSeat &&
        (history.length > historyBefore || sameActivation && priorFrame.turnDiscard === tail) ? tail : null;
      const fullyObserved = rawPainted !== null && settled !== null && !provisional;
      priorFrame = { time, geometry, activeSeat, observedWall, turnDiscard,
        fullySettled: fullyObserved,
        riverWasVisible: recenteredFirstTile || settled !== null || tiles.length > 0 };
      const partialOrdered = settled !== null && river?.length === settled.length ? river.map(entry => ({ ...entry })) : null;
      const ordered = partialOrdered?.every(entry => entry.position !== null) ? partialOrdered : null;
      if (drawOverlay && settled === null && historyBefore === history.length && !provisional &&
          !(coveredDrawGrid && tiles.length === river.length)) historyComplete = false;
      return { faces: settled, fullyObserved, ordered, partialOrdered, animation,
        history: history.map(entry => ({ ...entry })), historyComplete: historyComplete && (!provisional || pending.recorded) };
    },
  };
}
