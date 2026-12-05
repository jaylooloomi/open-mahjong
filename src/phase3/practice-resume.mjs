import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

function fingerprint(model) {
  const hand = model.seats?.find(seat => seat.position === 'bottom')?.hand;
  const river = model.visibleRiverFaces;
  const wall = Number.isInteger(model.remainingTiles) ? model.remainingTiles : null;
  if (!model.roundId || !model.board || (wall === null && !river?.length) ||
      !hand?.length || !hand.every(Boolean)) return null;
  return JSON.stringify([model.geometryVersion, wall, river, [...hand].sort(),
    model.seats.map(seat => [seat.position, seat.melds, river?.length ? null : seat.discardCount])]);
}

function publicFingerprint(model) {
  const river = model.visibleRiverFaces;
  const wall = Number.isInteger(model.remainingTiles) ? model.remainingTiles : null;
  if (!model.roundId || !model.board || !model.geometryVersion ||
      !Array.isArray(river) || river.length < (wall === null ? 8 : 4) ||
      new Set(river).size < (wall === null ? 5 : 3) || river.some(tile => !tile) ||
      model.seats?.length !== 4 || !model.seats.every(seat => seat.melds === null ||
        Array.isArray(seat.melds) && seat.melds.every(group => group.every(Boolean)))) return null;
  return JSON.stringify([model.geometryVersion, wall, river,
    model.seats.map(seat => [seat.position, seat.melds])]);
}

function normalizeSavedKey(key) {
  const parts = JSON.parse(key);
  if (parts[2]?.length) {
    parts[4] = parts[4].map(([position, melds]) => [position, melds, null]);
  }
  return JSON.stringify(parts);
}

function compatiblePublicCheckpoint(saved, key, publicKey) {
  if (!saved.publicKey || !publicKey) return false;
  const [, wall, river, seats] = JSON.parse(publicKey);
  const [, beforeWall, beforeRiver, beforeSeats] = JSON.parse(saved.publicKey);
  const extraDiscards = river.length - beforeRiver.length;
  const continuousRiver = extraDiscards >= 0 && extraDiscards <= 4 &&
    beforeRiver.every((tile, index) => tile === river[index]);
  const continuousWall = wall === beforeWall ||
    Number.isInteger(wall) && Number.isInteger(beforeWall) && beforeWall - wall >= 0 && beforeWall - wall <= 4;
  if (!continuousRiver || !continuousWall) return false;
  const sameMelds = seats.every(([position, melds], index) => {
    const [beforePosition, beforeMelds] = beforeSeats[index] ?? [];
    return position === beforePosition && (melds === null || beforeMelds === null ||
      JSON.stringify(melds) === JSON.stringify(beforeMelds));
  });
  if (!sameMelds) return false;
  if (!key || !saved.key) return JSON.stringify(seats) === JSON.stringify(beforeSeats);
  const hand = JSON.parse(key)[3];
  const beforeHand = JSON.parse(saved.key)[3];
  const [shorter, longer] = hand.length <= beforeHand.length ? [hand, beforeHand] : [beforeHand, hand];
  if (shorter.length < 5 || longer.length - shorter.length > 1) return false;
  const unmatched = [...longer];
  return shorter.every(tile => {
    const index = unmatched.indexOf(tile);
    if (index < 0) return false;
    unmatched.splice(index, 1);
    return true;
  });
}

export function createPracticeResume(logPath) {
  const instanceId = randomUUID();
  let path, saved, resumed, scope, lastWrite, fieldKey;
  let sessionId = randomUUID();

  async function select(target, reset) {
    saved = resumed = scope = lastWrite = fieldKey = undefined;
    sessionId = randomUUID();
    path = logPath && Number.isSafeInteger(target.handle) && Number.isSafeInteger(target.processId)
      ? join(dirname(dirname(logPath)), `resume-${target.processId}-${target.handle}.json`) : null;
    if (!path) return;
    if (reset) return rm(path, { force: true });
    const candidate = await readFile(path, 'utf8').then(JSON.parse).catch(() => null);
    if (candidate?.version === 1 && Date.now() - candidate.savedAt < 120_000) {
      try { saved = { ...candidate, key: candidate.key ? normalizeSavedKey(candidate.key) : null }; }
      catch { saved = undefined; }
    }
  }

  function project(model) {
    if (!model.roundId) return { ...model, sessionId };
    const round = JSON.stringify([model.runId, model.matchId, model.roundId]);
    if (scope && scope !== round) resumed = saved = undefined;
    scope = round;
    const key = fingerprint(model);
    const publicKey = publicFingerprint(model);
    // The first frame after attaching can have a readable hand but no river.
    // Wait for the public evidence before discarding a usable checkpoint.
    if (saved && (publicKey || !saved.publicKey && key)) {
      const sameExactState = key && saved.key &&
        JSON.stringify(JSON.parse(key).slice(1)) === JSON.stringify(JSON.parse(saved.key).slice(1));
      const samePublicState = compatiblePublicCheckpoint(saved, key, publicKey);
      if (sameExactState || samePublicState) {
        resumed = saved;
        sessionId = saved.sessionId;
      }
      saved = undefined;
    }
    if (!resumed) return { ...model, sessionId };
    const roundId = resumed.roundId ?? resumed.events.find(event => event.type === 'round-start')?.roundId ?? model.roundId;
    const offset = resumed.events[0]?.id ?? 0;
    const timeOffset = resumed.sourceTimeMs ?? 0;
    const events = model.events.filter(event => event.type !== 'round-start')
      .map(event => ({ ...event, roundId: event.roundId === model.roundId ? roundId : event.roundId, id: event.id + offset, timeMs: event.timeMs + timeOffset }));
    const seats = model.seats.map(seat => {
      const prior = resumed.seats.find(item => item.position === seat.position)?.activity ?? [];
      const oldMelds = prior.map(item => JSON.stringify([item.kind, [...item.tiles].sort()]));
      const activity = seat.activity.filter(item => {
        if (item.timeMs != null || !item.id.startsWith('meld/')) return true;
        const index = oldMelds.indexOf(JSON.stringify([item.kind, [...item.tiles].sort()]));
        if (index < 0) return true;
        oldMelds.splice(index, 1);
        return false;
      }).map(item => ({ ...item, id: instanceId + '/' + item.id, roundId: item.roundId === model.roundId ? roundId : item.roundId, timeMs: item.timeMs == null ? null : item.timeMs + timeOffset }));
      return { ...seat, activity: [...prior, ...activity] };
    });
    const localOwnTurns = model.roundScope?.ownTurns ?? 0;
    const roundScope = !Number.isSafeInteger(resumed.roundScope?.ownTurns) ? model.roundScope : {
      startObserved: resumed.roundScope.startObserved === true || model.roundScope?.startObserved === true,
      ownTurns: resumed.roundScope.ownTurns + Math.max(0, localOwnTurns - (resumed.hadOpenTurn ? 1 : 0)),
    };
    return { ...model, roundId, sessionId, resumedEventOffset: offset, sourceTimeMs: model.sourceTimeMs + timeOffset, roundScope,
      events: [...events, ...resumed.events].slice(0, 250), seats };
  }

  async function save(raw, model) {
    const key = fingerprint(raw);
    const publicKey = publicFingerprint(raw);
    if (!path || saved && !resumed || (!key && !publicKey)) return;
    const seats = model.seats.map(({ position, activity }) => ({ position, activity }));
    const hadOpenTurn = Boolean(raw.turnId);
    const nextField = JSON.stringify([key, publicKey, model.events[0]?.id, seats, model.roundScope, hadOpenTurn]);
    const now = Date.now();
    if (nextField === fieldKey && now - lastWrite < 10_000) return;
    await writeFile(path + '.tmp', JSON.stringify({ version: 1, savedAt: now, key, publicKey, sessionId,
      seats, events: model.events, roundId: model.roundId, sourceTimeMs: model.sourceTimeMs, roundScope: model.roundScope, hadOpenTurn }));
    await rename(path + '.tmp', path);
    lastWrite = now;
    fieldKey = nextField;
  }

  return { select, project, save };
}
