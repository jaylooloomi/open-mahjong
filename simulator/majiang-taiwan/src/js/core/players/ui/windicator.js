const winds = ['東', '南', '西', '北'];

export function formatRoundStatus({ windOfTheRound, hand, draws, dealerStreak }) {
  const labels = [`${winds[windOfTheRound]}風圈`, `第 ${hand} 局`];
  if (dealerStreak > 0) labels.push(`連莊 ${dealerStreak}`);
  if (draws > 0) labels.push(`流局重打 ${draws}`);
  return labels.join(' · ');
}

export function renderTableStatus(snapshot, root = document) {
  const bar = root.querySelector('.table-status');
  if (bar) {
    bar.hidden = !snapshot;
    bar.querySelector('[data-table-round]').textContent = snapshot ? formatRoundStatus(snapshot) : '';
  }
  for (const player of root.querySelectorAll('.players > .player')) {
    const wind = snapshot?.seatWinds[player.id];
    if (winds[wind]) player.dataset.seatWind = winds[wind];
    else delete player.dataset.seatWind;
    if (wind === 0) player.dataset.seatDealer = '莊';
    else delete player.dataset.seatDealer;
  }
}
