const positions = ['bottom', 'left', 'top', 'right'];
const state = {
  seats: positions.map((position, index) => ({
    position,
    hand: index === 0 ? ['5m', '5m', null] : null,
    discards: index === 1 ? ['E'] : [],
    melds: [],
    flowers: [],
  })),
  issues: [
    { path: '/seats/0/hand/2', reason: 'occluded' },
    { path: '/seats/1/hand', reason: 'hidden' },
  ],
};

export const table = {
  schemaVersion: 1,
  type: 'table',
  runId: 'playback-1',
  matchId: 'sample-game',
  roundId: 'round-1',
  turnId: 'turn-7',
  source: {
    mediaId: 'sample-clip', timeMs: 800, frameIndex: 48,
    originalTimeMs: 20800, originalFrameIndex: 1248, snapshotSequence: 12,
  },
  observedAtMs: 1000,
  availableAtMs: 1350,
  geometry: { version: 'geometry-2', width: 1150, height: 720 },
  state,
  turn: {
    selfSeat: 'bottom', activeSeat: 'bottom', canDiscard: true,
    eligibleSinceMs: 1000, deadlineAtMs: 4000, countdownSeconds: 3,
    candidateSlots: [
      { id: 'slot-1', tile: '5m', bounds: [90, 625, 33, 46] },
      { id: 'slot-2', tile: '5m', bounds: [126, 625, 33, 46] },
      { id: 'slot-3', tile: null, bounds: [162, 625, 33, 46] },
    ],
  },
};

export const decision = {
  schemaVersion: 1,
  runId: table.runId, matchId: table.matchId, roundId: table.roundId, turnId: table.turnId,
  mediaId: table.source.mediaId, sourceTimeMs: table.source.timeMs, sourceFrameIndex: table.source.frameIndex,
  geometryVersion: table.geometry.version,
  basedOnAvailableAtMs: table.availableAtMs, computedAtMs: 1600, strategyVersion: 'profile-1',
  candidates: table.turn.candidateSlots.map(slot => ({
    slotId: slot.id, offense: null, dealInRisk: null, nextSeatImpact: null, reasons: [],
  })),
  recommendedSlotId: null,
};

const { state: _state, turn: _turn, ...envelope } = table;
export const earlyDiscard = {
  ...envelope, type: 'discard', turnId: null,
  discard: { id: 'discard-7', position: 'right', tile: null },
};
export const confirmedDiscard = {
  ...earlyDiscard,
  availableAtMs: 1600,
  discard: { ...earlyDiscard.discard, tile: '9p' },
};
export const settlement = {
  ...envelope, type: 'settlement', turnId: null, geometry: null,
  settlement: { id: 'result-1', outcome: 'win', selfResult: null, netDelta: null },
};
