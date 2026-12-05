import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const fixture = JSON.parse(readFileSync(new URL('../fixtures/phase3/windows-event-baseline.json', import.meta.url)));

test('Windows B capture at two seconds has 504 ordered discards across ten actual games', () => {
  assert.equal(fixture.normal.length, 10);
  let count = 0;
  for (const { round, expected, events, analyses } of fixture.normal) {
    assert.deepEqual(events, expected, 'event stream, round ' + round);
    for (const [seat, tiles] of Object.entries(analyses)) {
      assert.deepEqual(tiles, expected.filter(([position]) => position === seat).map(([, face]) => face),
        'seat analysis, round ' + round + ', ' + seat);
    }
    count += events.length;
  }
  assert.equal(count, 504);
});

test('the fast Windows capture fixture keeps the observed 126 of 166 actions', () => {
  assert.equal(fixture.fast.length, 3);
  assert.equal(fixture.fast.reduce((count, round) => count + round.expected.length, 0), 166);
  assert.equal(fixture.fast.reduce((count, round) => count + round.events.length, 0), 126);
  for (const { expected, events } of fixture.fast) {
    let index = 0;
    for (const event of expected) {
      if (event[0] === events[index]?.[0] && event[1] === events[index]?.[1]) index++;
    }
    assert.equal(index, events.length, 'observations must retain the verified order and tile identities');
  }
});
