import { createHash } from 'node:crypto';
import { readSnapshotDocument } from '../phase1/read-snapshots.mjs';
import { CALIBRATION_RULESET, CALIBRATION_SEATS, isCalibrationDigest, isCalibrationTile } from './phase2-calibration.mjs';
import { knownMelds, tileCounts } from './phase2-hand-efficiency.mjs';

const count = value => Number.isSafeInteger(value) && value >= 0;
const text = (value, limit = 200) => typeof value === 'string' && value.length > 0 && value.length <= limit && value.trim() === value;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function seatKeys(value) {
  return value && Object.keys(value).length === 4 && CALIBRATION_SEATS.every(seat => Object.hasOwn(value, seat));
}

function covered(state, field, includeChildren = true) {
  return state.issues.some(({ path }) => path === field || field.startsWith(path + '/') ||
    (includeChildren && path.startsWith(field + '/')));
}

function readRiver(state, index) {
  const path = `/seats/${index}/discards`;
  const row = state.seats[index].discards;
  // A row-wide uncertainty can hide positions or truncate the row. Only a known
  // row length can anchor positional comparison of the independently seen tiles.
  if (!Array.isArray(row) || covered(state, path, false)) return null;
  return row.map((tile, slot) => isCalibrationTile(tile) && !covered(state, path + '/' + slot) ? tile : null);
}

function exposedCount(state, index) {
  const seat = state.seats[index];
  const path = `/seats/${index}`;
  if (!covered(state, path + '/visibleMeldGroups') && count(seat.visibleMeldGroups)) return seat.visibleMeldGroups;
  return covered(state, path + '/melds') ? null : knownMelds(seat)?.length ?? null;
}

function rotate(relative, owner) {
  const origin = CALIBRATION_SEATS.indexOf(owner);
  const offset = CALIBRATION_SEATS.indexOf(relative);
  return CALIBRATION_SEATS[(origin + offset) % CALIBRATION_SEATS.length];
}

function projectView(snapshot, anchor, owner, selfSeat, trace) {
  const { source, state } = snapshot ?? {};
  check(source?.frameIndex === anchor.frameIndex && source.timeMs === anchor.timeMs && snapshot.roundId === anchor.roundId,
    `${owner} 視角缺少精確同局畫格及時間。`);
  check(state.observation === 'table' && snapshot.signals?.gap !== true && !state.settlement?.outcome &&
    CALIBRATION_SEATS.includes(state.activeSeat) && !covered(state, '/activeSeat') &&
    rotate(state.activeSeat, owner) === selfSeat && count(state.remainingTiles) && state.remainingTiles <= 144 &&
    !covered(state, '/remainingTiles') && state.discardAnimation?.position !== state.activeSeat,
  `${owner} 視角的出牌前輪次或餘牌欠缺清楚證據。`);
  const bottom = state.seats[0];
  const { hand, melds } = bottom;
  const expected = owner === selfSeat ? 17 : 16;
  check(!covered(state, '/seats/0/hand') && !covered(state, '/seats/0/melds') && knownMelds(bottom) &&
    tileCounts(hand) && hand.length === expected - 3 * melds.length &&
    (bottom.concealedCount === null || bottom.concealedCount === hand.length), `${owner} 視角的本人手牌或牌組未完整辨識。`);
  const publicSeats = Object.fromEntries(state.seats.map((seat, index) => {
    const meldCount = exposedCount(state, index);
    const groups = covered(state, `/seats/${index}/melds`) ? null : knownMelds(seat);
    const faces = groups?.length === meldCount ? groups.map(group => group.toSorted().join(' ')).sort().join('|') : null;
    return [rotate(seat.position, owner), { river: readRiver(state, index), melds: meldCount, faces }];
  }));
  return { hand, melds, wall: state.remainingTiles, publicSeats, trace };
}

function indexPlans(manifest) {
  check(manifest?.schemaVersion === 1 && manifest.ruleset === CALIBRATION_RULESET &&
    ['observed', 'synthetic'].includes(manifest.dataKind) && Array.isArray(manifest.matches) && manifest.matches.length > 0 &&
    Array.isArray(manifest.decisions) && manifest.decisions.length > 0, '需要四視角同步清單與明確的資料類型。');
  const matches = new Map();
  for (const match of manifest.matches) {
    check(text(match?.matchId) && ['train', 'holdout'].includes(match.split) && !matches.has(match.matchId) && seatKeys(match.views),
      '場次識別、分組或四個錄影視角無效。');
    for (const view of Object.values(match.views)) {
      check(text(view?.video, 4096) && text(view.snapshotFile, 4096) && isCalibrationDigest(view.snapshotSha256),
        '每個錄影視角須指定影片、快照及預先核對的快照 SHA-256。');
    }
    matches.set(match.matchId, { ...match, decisions: [], sources: new Set() });
  }
  const turns = new Set();
  for (const [index, row] of manifest.decisions.entries()) {
    const match = matches.get(row?.matchId);
    const { roundId, turnId, selfSeat, candidates, anchors, syncReview, candidateReview } = row ?? {};
    const key = JSON.stringify([row?.matchId, roundId, turnId]);
    check(match && text(roundId) && text(turnId) && CALIBRATION_SEATS.includes(selfSeat) && !turns.has(key),
      '出牌決策的場次、牌局、回合或座位無效，亦不可重複。');
    check(Array.isArray(candidates) && candidates.length > 0 && candidates.every(isCalibrationTile) &&
      new Set(candidates).size === candidates.length && text(candidateReview?.reviewer) && text(candidateReview.evidence, 2000),
    '須明列獨立審閱確認的合法候選及審閱依據。');
    check(text(syncReview?.reviewer) && text(syncReview.eventId) && text(syncReview.evidence, 2000) && seatKeys(anchors) &&
      Object.values(anchors).every(anchor => count(anchor?.frameIndex) && Number.isFinite(anchor.timeMs) && anchor.timeMs >= 0 &&
        text(anchor.roundId) && text(anchor.syncEvidence, 2000)), '須附上四個精確同局畫格、同步事件及逐視角審閱依據。');
    match.decisions.push({ row, index, views: {} });
    turns.add(key);
  }
  return [...matches.values()];
}

function groupRecordings(matches) {
  const jobs = new Map();
  for (const match of matches) {
    check(match.decisions.length > 0, '每場錄影須指定至少一筆審閱決策。');
    for (const owner of CALIBRATION_SEATS) {
      const descriptor = match.views[owner];
      const { video, snapshotFile, snapshotSha256 } = descriptor;
      const key = JSON.stringify([video, snapshotFile, snapshotSha256]);
      if (!jobs.has(key)) jobs.set(key, { descriptor, assignments: [] });
      jobs.get(key).assignments.push({ match, owner });
    }
  }
  return jobs.values();
}

function indexRequestedFrames(snapshots, assignments) {
  const wanted = new Set(assignments.flatMap(({ match, owner }) =>
    match.decisions.map(({ row }) => row.anchors[owner].frameIndex)));
  const byFrame = new Map();
  for (const snapshot of snapshots) {
    const { frameIndex } = snapshot.source;
    if (!wanted.has(frameIndex)) continue;
    check(!byFrame.has(frameIndex), '同一快照檔含有重複的指定影格。');
    byFrame.set(frameIndex, snapshot);
  }
  return byFrame;
}

function matchingPublicEvidence(views, selfSeat) {
  const all = Object.entries(views);
  const wall = views[selfSeat].wall;
  check(all.every(([, view]) => view.wall === wall), '四個視角的已知餘牌數不一致。');
  const shared = Object.fromEntries(CALIBRATION_SEATS.map(seat => [seat, { riverRows: 0, meldCounts: 0 }]));
  for (const position of CALIBRATION_SEATS) {
    const rows = all.map(([owner, view]) => [owner, view.publicSeats[position]]);
    const rivers = rows.filter(([, evidence]) => evidence.river !== null);
    const melds = rows.filter(([, evidence]) => evidence.melds !== null);
    check(new Set(melds.map(([, evidence]) => evidence.melds)).size <= 1 &&
      melds.every(([, evidence]) => evidence.melds <= views[position].melds.length), '四個視角的已知牌組數不一致。');
    check(new Set(melds.map(([, evidence]) => evidence.faces).filter(faces => faces !== null)).size <= 1,
      '四個視角的已知牌組牌面不一致。');
    check(new Set(rivers.map(([, evidence]) => evidence.river.length)).size <= 1, '四個視角的已知牌河張數不一致。');
    const size = rivers[0]?.[1].river.length ?? 0;
    for (let slot = 0; slot < size; slot++) {
      const known = rivers.map(([, evidence]) => evidence.river[slot]).filter(tile => tile !== null);
      check(new Set(known).size <= 1, '四個視角的已知牌河位置順序或牌面不一致。');
    }
    if (rivers.length > 1) for (const [owner] of rivers) shared[owner].riverRows++;
    if (melds.length > 1) for (const [owner] of melds) shared[owner].meldCounts++;
  }
  return {
    wall, shared,
    openMelds: CALIBRATION_SEATS.map(position => views[selfSeat].publicSeats[position].melds),
  };
}

export async function prepareFourViewCalibrationInput(manifestBytes, loadView) {
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  const matches = indexPlans(manifest);
  const seenSources = new Map();
  const identifiedRounds = new Map();
  const seenFrames = new Set();
  for (const { descriptor, assignments } of groupRecordings(matches)) {
    const { snapshotBytes, videoSha256 } = await loadView(descriptor);
    const snapshotSha256 = digest(snapshotBytes);
    const firstOwner = assignments[0].owner;
    check(snapshotSha256 === descriptor.snapshotSha256, `${firstOwner} 快照檔 SHA-256 與審閱清單不符。`);
    const doc = readSnapshotDocument(snapshotBytes.toString('utf8'));
    check(doc.source.kind === 'video' && doc.source.sha256 === videoSha256,
      `${firstOwner} 錄影位元組 SHA-256 與第一階段快照來源不符。`);
    for (const { match: { split, sources } } of assignments) {
      check(!seenSources.has(videoSha256) || seenSources.get(videoSha256) === split, '同一錄影來源不可用於訓練與保留驗收組。');
      check(!sources.has(videoSha256), '各視角須使用獨立的錄影來源。');
      seenSources.set(videoSha256, split);
      sources.add(videoSha256);
    }
    const byFrame = indexRequestedFrames(doc.snapshots, assignments);
    for (const { match: { matchId, decisions: plans }, owner } of assignments) {
      for (const { row, views } of plans) {
        const anchor = row.anchors[owner];
        const frame = videoSha256 + ':' + anchor.frameIndex;
        check(!seenFrames.has(frame), '同一視角畫格不可重複用於多筆決策。');
        const round = JSON.stringify([videoSha256, anchor.roundId]);
        check(!identifiedRounds.has(round) || identifiedRounds.get(round) === matchId, '同一來源牌局不可歸入多個場次。');
        seenFrames.add(frame);
        identifiedRounds.set(round, matchId);
        views[owner] = projectView(byFrame.get(anchor.frameIndex), anchor, owner, row.selfSeat,
          { videoSha256, snapshotSha256, frameIndex: anchor.frameIndex, timeMs: anchor.timeMs, roundId: anchor.roundId,
            syncEvidence: anchor.syncEvidence });
      }
    }
  }
  const decisions = Array(manifest.decisions.length);
  for (const { matchId, split, decisions: plans } of matches) {
    for (const { row: { roundId, turnId, selfSeat, candidates, syncReview, candidateReview }, index, views } of plans) {
      const { wall, shared, openMelds } = matchingPublicEvidence(views, selfSeat);
      const own = views[selfSeat];
      check(candidates.every(tile => own.hand.includes(tile)), '審閱的合法候選須存在於出牌者同幀手牌。');
      const ordered = CALIBRATION_SEATS.map(position => [position, views[position]]);
      const seats = Object.fromEntries(ordered.map(([position, { hand, melds }]) => [position, { hand, melds }]));
      check(tileCounts(Object.values(seats).flatMap(({ hand, melds }) => [...hand, ...melds.flat()])), '同幀四家合計有超過四張同牌。');
      decisions[index] = { split, matchId, roundId, turnId,
        source: { sha256: own.trace.videoSha256, frameIndex: own.trace.frameIndex },
        publicState: { selfSeat, remainingTiles: wall, openMelds }, candidates, seats,
        alignment: { syncReview, candidateReview,
          views: Object.fromEntries(ordered.map(([position, { trace }]) =>
            [position, { ...trace, matchingPublicEvidence: shared[position] }])) },
      };
    }
  }
  return { schemaVersion: 1, ruleset: CALIBRATION_RULESET, dataKind: manifest.dataKind,
    fourViewManifestSha256: digest(manifestBytes), decisions };
}
