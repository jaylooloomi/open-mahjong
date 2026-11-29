import assert from 'node:assert/strict';
import { settlement, table } from '../../fixtures/phase-two-contract.mjs';

const hand = ['1m', '1m', '2m', '3m', '4p', '5p', '6p', '7p', '8p', '9p', '4s', '5s', '6s', '7s', '8s', '9s', 'F'];
const opponents = [
  { position: 'left', hand: null, discards: [], melds: [], flowers: [], passedWin: true },
  { position: 'top', hand: null, discards: [], melds: [], flowers: [], passedWin: true },
  { position: 'right', hand: ['F', 'F', 'E', 'E'], discards: [],
    melds: [['1p', '2p', '3p'], ['4p', '5p', '6p'], ['7p', '8p', '9p'], ['1s', '2s', '3s']], flowers: [], passedWin: false },
];

export async function verifyPolicyInBrowser(page, videoUrl, mediaId) {
  const harness = new URL('/__phase2-policy-browser-check', videoUrl).href;
  const serveHarness = route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: [
    '<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>策略測試</title>',
    '<link rel="stylesheet" href="/web/phase2/phase2-interface.css"><main id="fixture"></main></html>',
  ].join('') });
  await page.route(harness, serveHarness);
  try {
    await page.goto(harness);
    const evidence = await page.evaluate(async ({ videoUrl, mediaId, table, settlement, hand, opponents }) => {
      const { mountPhaseTwoInterface } = await import('/web/phase2/phase2-interface.mjs');
      const { createStrategyRuntime } = await import('/src/phase2/phase2-strategy.mjs');
      const element = id => document.getElementById('phase2-' + id);
      let runtime = createStrategyRuntime();
      let latestFrame;
      let frameWaiter;
      let appliedFrame = null;

      const view = mountPhaseTwoInterface(document.getElementById('fixture'), {
        onFrame(frame) {
          latestFrame = frame;
          frameWaiter?.(frame);
          frameWaiter = null;
        },
        onStrategyMode({ mode }) {
          runtime.setMode(mode);
          sync();
        },
      });

      function sync() {
        const state = runtime.status();
        view.setStrategy({ ...state, name: state.styleName, version: state.strategyVersion });
      }

      async function frameEnvelope(roundId, turnId) {
        let frame = latestFrame;
        if (!frame || frame === appliedFrame) {
          frame = await new Promise((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error('No new presented policy fixture frame.')), 3000);
            frameWaiter = next => {
              clearTimeout(timeout);
              resolve(next);
            };
          });
        }
        appliedFrame = frame;
        return {
          runId: frame.runId, matchId: 'policy-fixture', roundId, turnId,
          source: { mediaId, timeMs: frame.mediaTimeMs, frameIndex: null,
            originalTimeMs: null, originalFrameIndex: null, snapshotSequence: null },
          observedAtMs: frame.observedAtMs, availableAtMs: view.now(),
          geometry: { version: frame.geometryVersion, width: view.video.videoWidth, height: view.video.videoHeight },
        };
      }

      async function turn(roundId, turnId, { score = false } = {}) {
        const frame = await frameEnvelope(roundId, turnId);
        const slots = hand.map((tile, index) => ({ id: `slot-${index + 1}`, tile, bounds: null }));
        const observation = {
          ...table, ...frame,
          state: {
            seats: [{ position: 'bottom', hand, discards: [], melds: [], flowers: [] }, ...opponents],
            issues: [], remainingTiles: 25,
          },
          turn: { ...table.turn, eligibleSinceMs: frame.observedAtMs, deadlineAtMs: frame.observedAtMs + 2000,
            countdownSeconds: 2, candidateSlots: slots },
        };
        runtime.observe(observation);
        if (!view.receiveObservation(observation)) throw new Error('Policy table was not delivered to the mounted interface.');
        const decision = score ? runtime.recommend(observation, view.now()) : null;
        sync();
        if (score && (!decision || !view.receiveDecision(decision, observation))) {
          throw new Error('Policy decision was not delivered to the mounted interface.');
        }
        return decision;
      }

      async function result(roundId, selfResult, netDelta) {
        const frame = await frameEnvelope(roundId, null);
        const message = { ...settlement, ...frame,
          settlement: { id: `${roundId}/settlement`, outcome: 'win', selfResult, netDelta } };
        runtime.observe(message);
        if (!view.receiveObservation(message)) throw new Error('Policy settlement was not delivered to the mounted interface.');
        sync();
      }

      function display() {
        return {
          mode: element('strategy-mode').value,
          name: element('strategy').textContent,
          reason: element('strategy-reason').textContent,
          next: element('next-strategy').hidden ? null : element('next-strategy').textContent,
          outcome: element('outcome').textContent,
          riskStreak: runtime.status().highRiskStreak,
        };
      }

      async function highTurn(turnId) {
        const decision = await turn('risk-round', turnId, { score: true });
        const attack = decision.candidates.find(candidate => candidate.slotId === decision.recommendations.attack);
        const rows = [...element('candidates').querySelectorAll('tr[data-slot-id]')];
        return { ...display(), attackTile: attack?.tile, attackRisk: attack?.dealInRisk.level,
          attackRiskText: rows.find(row => row.dataset.slotId === attack?.slotId)?.children[2].textContent,
          rows: rows.length };
      }

      try {
        await view.open({ src: videoUrl, mediaId });
        view.video.muted = true;
        await view.video.play();
        const startedAt = view.video.currentTime;
        sync();
        await turn('outcome-1', 'outcome-turn-1');
        await result('outcome-1', 'loss', -100);
        const afterLoss = display();
        await turn('outcome-2', 'outcome-turn-2');
        const afterNextRound = display();
        await result('outcome-2', 'win', 100);
        const afterFirstWin = display();
        await turn('outcome-3', 'outcome-turn-3');
        await result('outcome-3', 'win', 100);
        const afterSecondWin = display();
        await turn('outcome-4', 'outcome-turn-4');
        const afterWinningRounds = display();

        runtime = createStrategyRuntime();
        sync();
        const first = await highTurn('risk-turn-1');
        const second = await highTurn('risk-turn-2');
        const third = await highTurn('risk-turn-3');
        const select = element('strategy-mode');
        select.value = 'offense';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        const manualReset = display();
        const repeated = await highTurn('risk-turn-3');
        const nextFirst = await highTurn('risk-turn-4');
        const nextSecond = await highTurn('risk-turn-5');
        const nextThird = await highTurn('risk-turn-6');
        const session = view.readSession();

        return {
          playback: { rate: view.video.playbackRate, advanced: view.video.currentTime > startedAt,
            unchangedSource: view.video.currentSrc === videoUrl, mockActions: session.actions.length },
          outcomes: { afterLoss, afterNextRound, afterFirstWin, afterSecondWin, afterWinningRounds },
          risk: { first, second, third, manualReset, repeated, nextFirst, nextSecond, nextThird },
        };
      } finally {
        view.dispose();
      }
    }, { videoUrl, mediaId, table, settlement, hand, opponents });

    const { playback, outcomes, risk } = evidence;
    assert.deepEqual(playback, { rate: 1, advanced: true, unchangedSource: true, mockActions: 0 });
    assert.equal(outcomes.afterLoss.mode, 'offense');
    assert.match(outcomes.afterLoss.outcome, /-100/u);
    assert.match(outcomes.afterLoss.next, /下一局.* (?:偏防守).*連勝 0/u);
    assert.equal(outcomes.afterNextRound.mode, 'defense');
    assert.match(outcomes.afterNextRound.reason, /輸局或淨損/u);
    assert.equal(outcomes.afterFirstWin.mode, 'defense');
    assert.match(outcomes.afterFirstWin.next, /連勝 1/u);
    assert.equal(outcomes.afterSecondWin.mode, 'defense');
    assert.match(outcomes.afterSecondWin.next, /下一局.* (?:偏進攻).*連勝兩局/u);
    assert.equal(outcomes.afterWinningRounds.mode, 'offense');
    assert.match(outcomes.afterWinningRounds.reason, /連勝兩局/u);

    const rounds = [risk.first, risk.second, risk.third, risk.repeated, risk.nextFirst, risk.nextSecond, risk.nextThird];
    assert.deepEqual(rounds.map(turn => turn.mode), ['offense', 'offense', 'defense', 'offense', 'offense', 'offense', 'defense']);
    assert.deepEqual(rounds.map(turn => turn.riskStreak), [1, 2, 3, 0, 1, 2, 3]);
    assert.ok(rounds.every(turn => turn.attackTile === 'F' && turn.attackRisk === 'high' && turn.rows === 17));
    assert.ok(rounds.every(turn => turn.attackRiskText?.startsWith('高')));
    assert.match(risk.third.reason, /連續 3 手/u);
    assert.equal(risk.manualReset.mode, 'offense');
    assert.match(risk.manualReset.reason, /手動切回進攻/u);
    return { id: 'strategy-policy-harness', covers: ['U4', 'U5'], evidenceType: 'synthetic-policy-input-on-real-1x-video', ...evidence };
  } finally {
    await page.unroute(harness, serveHarness);
  }
}
