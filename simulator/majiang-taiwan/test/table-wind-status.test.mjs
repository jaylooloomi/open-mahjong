import assert from 'node:assert/strict';
import test from 'node:test';
import { formatRoundStatus, renderTableStatus } from '../src/js/core/players/ui/windicator.js';

const start = { windOfTheRound: 0, hand: 1, draws: 0, dealerStreak: 0, seatWinds: [0, 1, 2, 3] };

test('the upper rim displays hand, round wind, extension, and redraw', () => {
  assert.equal(formatRoundStatus(start), '東風圈 · 第 1 局');
  assert.equal(formatRoundStatus({ ...start, hand: 2 }), '東風圈 · 第 2 局');
  assert.equal(formatRoundStatus({ ...start, windOfTheRound: 1, hand: 8, draws: 1, dealerStreak: 2 }),
    '南風圈 · 第 8 局 · 連莊 2 · 流局重打 1');
});

test('actual nameplates receive winds by seat ID, transfer 莊, and reset without affecting names', () => {
  const round = {};
  const seats = ['2', '0', '3', '1'].map(id => ({ id, dataset: { name: id } }));
  const byId = id => seats.find(seat => seat.id === id).dataset;
  const bar = { hidden: true, querySelector: selector => selector === '[data-table-round]' ? round : null };
  const root = {
    querySelector: selector => selector === '.table-status' ? bar : null,
    querySelectorAll: selector => selector === '.players > .player' ? seats : [],
  };

  renderTableStatus(start, root);
  assert.equal(bar.hidden, false);
  assert.equal(round.textContent, '東風圈 · 第 1 局');
  assert.deepEqual(byId('0'), { name: '0', seatWind: '東', seatDealer: '莊' });
  assert.deepEqual(byId('2'), { name: '2', seatWind: '西' });

  renderTableStatus({ ...start, hand: 2, seatWinds: [3, 0, 1, 2] }, root);
  assert.equal(round.textContent, '東風圈 · 第 2 局');
  assert.deepEqual(byId('0'), { name: '0', seatWind: '北' });
  assert.deepEqual(byId('1'), { name: '1', seatWind: '東', seatDealer: '莊' });
  assert.deepEqual(byId('2'), { name: '2', seatWind: '南' });
  assert.deepEqual(byId('3'), { name: '3', seatWind: '西' });

  renderTableStatus(null, root);
  assert.equal(bar.hidden, true);
  assert.equal(round.textContent, '');
  for (const seat of seats) assert.deepEqual(seat.dataset, { name: seat.id });
});
