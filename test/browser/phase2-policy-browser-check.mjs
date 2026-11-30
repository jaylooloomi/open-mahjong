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
      const { FACE_ORDER } = await import('/src/phase2/phase2-hand-efficiency.mjs');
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

      async function opponentWaitPanel() {
        const panel = element('opponent-waits');
        const self = element('self-read');
        const overlay = element('opponent-seat-overlay');
        const publicDetail = self.querySelector('details');
        const left = panel.querySelector('[data-position="left"]');
        const top = panel.querySelector('[data-position="top"]');
        const right = panel.querySelector('[data-position="right"]');
        const cue = detail => detail.querySelector('summary').textContent;
        const open = detail => new Promise(resolve => {
          detail.addEventListener('toggle', resolve, { once: true });
          detail.open = true;
        });
        const model = (tile, probability, priority, evidence = []) => ({
          tile, estimatedProbability: probability, priority, probabilityKind: 'shape-model', evidence,
        });
        const observed = (tile, probability) => ({ tile, estimatedProbability: probability, probabilityKind: 'observed-shape' });
        const allFaces = entries => FACE_ORDER.map(tile => entries.find(entry => entry.tile === tile) ?? { tile });
        const initiallyHidden = panel.hidden;
        const selfInitiallyHidden = self.hidden;
        const evidenceCount = 2;
        const fixture = { roundId: 'wait-fixture', event: { type: 'discard', position: 'left', tile: '5m', timeMs: 14100 }, seats: [
          { position: 'left', evidenceCount, tiles: allFaces([model('8m', .356, 4, ['公開牌局形狀及捨牌']), model('5m', 0, 0)]) },
          { position: 'top', evidenceCount, tiles: allFaces([observed('F', 1), observed('S', 0)]) },
          { position: 'right', evidenceCount, tiles: allFaces([{ tile: '2p', priority: 1, estimatedProbability: .25, probabilityKind: 'calibrated' }]) },
        ] };
        view.setOpponentWaits(fixture);
        const oldFormatCompatible = self.hidden && !panel.hidden;
        const visibleBeforeOwnTurn = !panel.hidden && !view.readSession().observation;
        const seatCards = [...overlay.querySelectorAll('[data-position]')];
        const firstCards = seatCards.map(card => ({
          position: card.dataset.position,
          kind: card.querySelector('.phase2-seat-wait-kind').textContent,
          entries: [...card.querySelectorAll('[data-tile]')].map(row => [row.dataset.tile, row.textContent]),
        }));
        const onBoardBeforeOwnTurn = !overlay.hidden && visibleBeforeOwnTurn;
        await Promise.all([open(left), open(top), open(right)]);
        const tileText = (detail, tile) => detail.querySelector(`[data-tile="${tile}"]`).textContent;
        const first = {
          event: element('opponent-waits-event').textContent,
          faces: [left, top, right].map(detail => detail.querySelectorAll('[data-tile]').length),
          leftCue: cue(left),
          shape: tileText(left, '8m'),
          zero: tileText(left, '5m'),
          noEvidence: tileText(left, '9s'),
          observed: tileText(top, 'F'),
          ruledOut: tileText(top, 'S'),
          calibrated: tileText(right, '2p'),
        };
        view.setOpponentWaits({ ...fixture, event: { type: 'pon', position: 'right', tile: '2p', timeMs: 16100 },
          seats: [{ ...fixture.seats[0], evidenceCount: 3, tiles: allFaces([model('3m', .4, 5), ...fixture.seats[0].tiles]) },
            ...fixture.seats.slice(1)] });
        const changed = { event: element('opponent-waits-event').textContent, cue: cue(left), expanded: left.open,
          rankedFirst: left.querySelector('[data-tile]').dataset.tile,
          onBoardFirst: seatCards[0].querySelector('[data-tile]').dataset.tile };
        view.setOpponentWaits({ ...fixture, seats: fixture.seats.slice(0, 2) });
        const goneSeat = seatCards[2].querySelector('.phase2-seat-wait-kind').textContent === '證據不足' &&
          seatCards[2].querySelector('[data-tile]') === null;
        view.setOpponentWaits({ ...fixture, events: [{ type: 'gap' }] });
        const clearOnGap = overlay.hidden;
        const selfRead = { target: 'bottom', visibility: 'public-only', evidenceCount: 3, hand: ['PRIVATE-HAND-SENTINEL'],
          tiles: allFaces([model('4s', .5, 5, ['底家曾捨兩張索子']), model('7s', .34, 4), model('6p', .28, 3),
            model('4m', .11, 2), { ...observed('S', 1), priority: 10, evidence: ['PRIVATE-WAIT-SENTINEL'] }]) };
        view.setOpponentWaits({ ...fixture, selfRead });
        const selfVisible = !self.hidden && !panel.hidden;
        const selfOutline = cue(publicDetail);
        await open(publicDetail);
        const publicOnly = {
          scope: self.querySelector('.phase2-wait-scope').textContent,
          faces: publicDetail.querySelectorAll('[data-tile]').length,
          shape: tileText(publicDetail, '4s'),
          fourth: tileText(publicDetail, '4m'),
          rejectedExact: tileText(publicDetail, 'S'),
          privateFieldsHidden: !self.textContent.includes('PRIVATE-HAND-SENTINEL') &&
            !self.textContent.includes('PRIVATE-WAIT-SENTINEL'),
        };
        view.setOpponentWaits({ ...fixture, selfRead: { ...selfRead, visibility: 'private' } });
        const rejectsPrivateReport = self.hidden && !panel.hidden;
        view.setOpponentWaits({ ...fixture, selfRead });
        const preservesOpen = publicDetail.open && publicDetail.querySelectorAll('[data-tile]').length === 34;
        view.setOpponentWaits(fixture);
        const oldFormatHidesPriorReport = self.hidden && !panel.hidden && publicDetail.querySelectorAll('[data-tile]').length === 0;
        const candidate = (tiles, share = 1 / 3) => ({ id: tiles.join('-'), tiles, share });
        const equalGroups = { basis: 'equal-candidates', groups: [
          candidate(['2m', '5m', '8m']), candidate(['1s', '4s', '7s']), candidate(['3s', '6s', '9s']),
        ] };
        const groupFixture = { ...fixture, seats: [
          { ...fixture.seats[0], waitGroups: equalGroups },
          { ...fixture.seats[1], waitGroups: { basis: 'observed-waits', groups: [candidate(['F'], null)] } },
          { ...fixture.seats[2], waitGroups: { basis: 'unknown', groups: [] } },
        ] };
        const groupRows = root => [...root.querySelectorAll('[data-wait-group]')].map(row => row.textContent);
        const cardKind = index => seatCards[index].querySelector('.phase2-seat-wait-kind').textContent;
        view.setOpponentWaits({ ...groupFixture, selfRead: { ...selfRead, waitGroups: equalGroups } });
        const groupDisplay = {
          kind: cardKind(0), cards: seatCards.map(groupRows),
          expanded: groupRows(left), cue: cue(left), note: left.querySelector('.phase2-wait-groups p').textContent,
          observed: cardKind(1), unknown: cardKind(2),
          legacyRows: left.querySelectorAll('[data-tile]').length, self: groupRows(publicDetail),
        };
        const fourGroups = { basis: 'equal-candidates', groups: [candidate(['1m', '4m', '7m'], .25),
          ...equalGroups.groups.map(group => ({ ...group, share: .25 }))] };
        const privateGroups = { basis: 'observed-waits', groups: [{ id: 'PRIVATE-WAIT-GROUP-SENTINEL', tiles: ['S'], share: null }] };
        view.setOpponentWaits({ ...groupFixture, event: { type: 'discard', position: 'right', tile: '7s', timeMs: 17100 }, seats: [
          { ...groupFixture.seats[0], waitGroups: fourGroups },
          { ...groupFixture.seats[1], waitGroups: { basis: 'observed-waits', groups: [] } }, groupFixture.seats[2],
        ], selfRead: { ...selfRead, waitGroups: privateGroups } });
        const groupChanged = {
          event: element('opponent-waits-event').textContent, kind: cardKind(0), card: groupRows(seatCards[0]),
          expanded: groupRows(left), open: left.open, notReady: cardKind(1), self: groupRows(publicDetail),
          privateGroupHidden: !self.querySelector('[data-wait-group="PRIVATE-WAIT-GROUP-SENTINEL"]'),
        };
        const allGroups = ['m', 'p', 's'].flatMap(suit => ['147', '258', '369']
          .map(family => candidate([...family].map(rank => rank + suit), 1 / 16)))
          .concat(['E', 'S', 'W', 'N', 'C', 'F', 'P'].map(honor => candidate([honor], 1 / 16)));
        const denseFixture = { ...fixture, seats: fixture.seats.map((seat, index) => ({
          ...seat, waitGroups: { basis: 'equal-candidates', groups: [...allGroups.slice(index), ...allGroups.slice(0, index)] },
        })) };
        return { initiallyHidden, visibleBeforeOwnTurn, first, changed, panel, self, overlay, fixture: denseFixture,
          groupDisplay, groupChanged,
          onBoard: { firstCards, onBoardBeforeOwnTurn, goneSeat, clearOnGap }, selfRead: {
          selfInitiallyHidden, oldFormatCompatible, selfVisible, selfOutline, publicOnly, rejectsPrivateReport,
          preservesOpen, oldFormatHidesPriorReport,
        } };
      }

      try {
        const { panel, self, overlay, fixture, ...waits } = await opponentWaitPanel();
        await view.open({ src: videoUrl, mediaId });
        waits.clearOnRun = panel.hidden;
        waits.selfRead.clearOnRun = self.hidden;
        waits.onBoard.clearOnRun = overlay.hidden;
        if (!view.video.videoWidth) await new Promise(resolve => view.video.addEventListener('loadedmetadata', resolve, { once: true }));
        const stage = element('stage');
        stage.style.height = '270px';
        view.setOpponentWaits(fixture);
        waits.onBoard.pointerTransparent = getComputedStyle(overlay).pointerEvents === 'none';
        const within = (inner, outer) => inner.left >= outer.left - 1 && inner.top >= outer.top - 1 &&
          inner.right <= outer.right + 1 && inner.bottom <= outer.bottom + 1;
        const fullyRendered = node => node.scrollWidth <= node.clientWidth + 1 && node.scrollHeight <= node.clientHeight + 1;
        const clipsContent = node => getComputedStyle(node).overflow !== 'visible';
        const overlaps = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
        waits.onBoard.mobile = [];
        for (const width of [296, 320, 390]) {
          stage.style.width = `${width}px`;
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const stageBox = stage.getBoundingClientRect();
          const image = overlay.getBoundingClientRect();
          const scale = Math.min(stageBox.width / view.video.videoWidth, stageBox.height / view.video.videoHeight);
          const cards = [...overlay.querySelectorAll('.phase2-seat-wait')];
          const [leftBox, topBox, rightBox] = cards.map(card => card.getBoundingClientRect());
          const seats = cards.map(card => {
            const box = card.getBoundingClientRect();
            const list = card.querySelector('.phase2-seat-wait-list');
            const listBox = list.getBoundingClientRect();
            const rows = [...list.querySelectorAll('[data-wait-group]')];
            return { position: card.dataset.position, x: (box.left + box.width / 2 - image.left) / image.width,
              y: (box.top - image.top) / image.height, inside: within(box, image) && fullyRendered(card),
              bottomClearance: image.bottom - box.bottom,
              kind: card.querySelector('.phase2-seat-wait-kind').textContent,
              tiles: rows.map(row => row.textContent),
              unclipped: fullyRendered(list) && within(listBox, box) && rows.every(row => {
                const range = document.createRange();
                const rowBox = row.getBoundingClientRect();
                range.selectNodeContents(row);
                const textBox = range.getBoundingClientRect();
                return rowBox.width > 0 && rowBox.height > 0 && within(rowBox, listBox) &&
                  within(textBox, box) && textBox.left >= rowBox.left - 1 && textBox.right <= rowBox.right + 1 &&
                  (!clipsContent(list) || within(textBox, listBox)) && (!clipsContent(row) || within(textBox, rowBox)) &&
                  fullyRendered(row);
              }),
            };
          });
          waits.onBoard.mobile.push({ width, imageWidth: image.width, imageHeight: image.height, seats,
            fitted: Math.abs(image.width - view.video.videoWidth * scale) < 1 &&
              Math.abs(image.height - view.video.videoHeight * scale) < 1 &&
              Math.abs(image.top - stageBox.top - (stageBox.height - image.height) / 2) < 1,
            separate: !overlaps(leftBox, topBox) && !overlaps(topBox, rightBox) && !overlaps(leftBox, rightBox),
          });
        }
        stage.style.removeProperty('width');
        stage.style.removeProperty('height');
        view.video.muted = true;
        await view.video.play();
        const startedAt = view.video.currentTime;
        sync();
        await turn('outcome-1', 'outcome-turn-1');
        await result('outcome-1', 'loss', -100);
        waits.onBoard.clearOnSettlement = overlay.hidden;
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
          waits,
        };
      } finally {
        view.dispose();
      }
    }, { videoUrl, mediaId, table, settlement, hand, opponents });

    const { playback, outcomes, risk, waits } = evidence;
    assert.deepEqual(playback, { rate: 1, advanced: true, unchangedSource: true, mockActions: 0 });
    assert.ok(waits.initiallyHidden && waits.visibleBeforeOwnTurn && waits.clearOnRun);
    assert.deepEqual(waits.first.faces, [34, 34, 34]);
    assert.match(waits.first.event, /00:14.*左家.*捨5萬/u);
    assert.match(waits.first.leftCue, /8萬 35.6%.*若已聽牌/u);
    assert.match(waits.first.shape, /35.6%.*若已聽牌.*公開牌局形狀及捨牌/u);
    assert.match(waits.first.zero, /不符合目前牌型假設/u);
    assert.match(waits.first.noEvidence, /未知/u);
    assert.match(waits.first.observed, /牌型可證.*等此牌/u);
    assert.match(waits.first.ruledOut, /牌型可證.*未等此牌/u);
    assert.match(waits.first.calibrated, /25.0%.*校準估計/u);
    assert.match(waits.changed.event, /00:16.*右家.*碰2筒/u);
    assert.equal(waits.changed.expanded, true);
    assert.match(waits.changed.cue, /3萬 40.0%、8萬 35.6%/u);
    assert.equal(waits.changed.rankedFirst, '3m');
    const onBoard = waits.onBoard;
    assert.ok(onBoard.onBoardBeforeOwnTurn && onBoard.goneSeat && onBoard.clearOnGap && onBoard.clearOnRun &&
      onBoard.clearOnSettlement && onBoard.pointerTransparent);
    assert.deepEqual(onBoard.firstCards, [
      { position: 'left', kind: '若已聽牌', entries: [['8m', '8萬35.6%']] },
      { position: 'top', kind: '牌型可證', entries: [['F', '發']] },
      { position: 'right', kind: '校準估計', entries: [['2p', '2筒25.0%']] },
    ]);
    assert.equal(waits.changed.onBoardFirst, '3m');
    const groupLabels = ['147萬', '258萬', '369萬', '147筒', '258筒', '369筒', '147條', '258條', '369條',
      '東', '南', '西', '北', '中', '發', '白'];
    assert.deepEqual(onBoard.mobile.map(layout => layout.width), [296, 320, 390]);
    for (const layout of onBoard.mobile) {
      const [left, across, right] = layout.seats;
      assert.ok(Math.abs(layout.imageWidth - layout.width) < 1 && layout.fitted && layout.separate, JSON.stringify(layout));
      assert.ok(layout.seats.every(card => card.inside && card.unclipped), JSON.stringify(layout));
      assert.ok(left.x < .25 && right.x > .75 && across.x > .45 && across.x < .8 &&
        across.y < left.y && Math.abs(left.y - right.y) < .001, JSON.stringify(layout));
      for (const [index, seat] of layout.seats.entries()) {
        assert.equal(seat.kind, '16組 · 各6.3%');
        assert.deepEqual(seat.tiles, [...groupLabels.slice(index), ...groupLabels.slice(0, index)]);
      }
    }
    const selfRead = waits.selfRead;
    assert.ok(selfRead.selfInitiallyHidden && selfRead.oldFormatCompatible && selfRead.selfVisible && selfRead.clearOnRun);
    assert.match(selfRead.selfOutline, /4索 50.0%、7索 34.0%、6筒 28.0%.*若已聽牌/u);
    assert.doesNotMatch(selfRead.selfOutline, /4萬|南/u);
    assert.equal(selfRead.publicOnly.scope, '左家、對家、右家可見的共同牌桌資訊');
    assert.equal(selfRead.publicOnly.faces, 34);
    assert.match(selfRead.publicOnly.shape, /50.0%.*若已聽牌.*底家曾捨兩張索子/u);
    assert.match(selfRead.publicOnly.fourth, /11.0%.*若已聽牌/u);
    assert.equal(selfRead.publicOnly.rejectedExact, '南未知');
    assert.ok(selfRead.publicOnly.privateFieldsHidden && selfRead.rejectsPrivateReport &&
      selfRead.preservesOpen && selfRead.oldFormatHidesPriorReport);
    const { groupDisplay, groupChanged } = waits;
    assert.equal(groupDisplay.kind, '3組 · 各33.3%');
    assert.deepEqual(groupDisplay.cards, [['258萬', '147條', '369條'], ['發'], []]);
    assert.deepEqual(groupDisplay.expanded, ['2萬、5萬、8萬33.3%', '1條、4條、7條33.3%', '3條、6條、9條33.3%']);
    assert.match(groupDisplay.cue, /2萬、5萬、8萬 33.3% 等 3 組 · 分組均分/u);
    assert.match(groupDisplay.note, /假設已聽牌.*組合占比/u);
    assert.equal(groupDisplay.observed, '牌型可證');
    assert.equal(groupDisplay.unknown, '證據不足');
    assert.equal(groupDisplay.legacyRows, 34);
    assert.deepEqual(groupDisplay.self, groupDisplay.expanded);
    assert.match(groupChanged.event, /00:17.*右家.*捨7索/u);
    assert.equal(groupChanged.kind, '4組 · 各25.0%');
    assert.deepEqual(groupChanged.card, ['147萬', '258萬', '147條', '369條']);
    assert.deepEqual(groupChanged.expanded, ['1萬、4萬、7萬25.0%', '2萬、5萬、8萬25.0%', '1條、4條、7條25.0%', '3條、6條、9條25.0%']);
    assert.equal(groupChanged.notReady, '牌型未聽牌');
    assert.ok(groupChanged.open && groupChanged.privateGroupHidden);
    assert.deepEqual(groupChanged.self, []);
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
