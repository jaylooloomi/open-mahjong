import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openPracticeMonitorLog } from '../src/phase3/practice-monitor-log.mjs';

test('keeps frame health, status changes, and unique timeline events in a local monitor log', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'mahjong-monitor-log-'));
  let time = 1000;
  const log = await openPracticeMonitorLog(directory, { now: () => time });
  t.after(async () => {
    await log.close();
    await rm(directory, { recursive: true, force: true });
  });
  const first = { id: 1, type: 'round-start', label: '讀到新局' };
  const second = { id: 2, type: 'discard', label: '右家捨牌 二條' };
  const model = { status: 'table', frameIndex: 4, runId: 'first', roundId: 'round-1', events: [second, first],
    adviceState: 'waiting-rack', activeSeat: 'bottom' };
  await log.record('session-start');
  await log.observe(model);
  await log.observe(model);
  time += 10_000;
  await log.observe({ ...model, frameIndex: 6 });
  await log.observe({ ...model, status: 'paused', blockedReason: 'window-not-foreground', frameIndex: null,
    adviceState: 'blocked', activeSeat: null });
  await log.record('target-selected', { region: { x: 0, y: 0, width: 640, height: 640 } });
  await log.observe({ ...model, runId: null, frameIndex: null, events: [first] });
  await log.observe({ ...model, runId: 'second', frameIndex: 7, events: [second, first] });
  await log.close();
  const rows = (await readFile(log.path, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(rows[0].type, 'session-start');
  assert.deepEqual(rows.filter(row => row.type === 'table-event').map(row => row.event.id), [1, 2, 1, 2]);
  const states = rows.filter(row => row.type === 'capture-state');
  assert.deepEqual(states.map(row => row.reason), [null, 'window-not-foreground', null]);
  const advice = rows.filter(row => row.type === 'advice-status');
  assert.deepEqual(advice.map(row => [row.status, row.activeSeat, row.reason]),
    [['waiting-rack', 'bottom', null], ['blocked', null, 'window-not-foreground'], ['waiting-rack', 'bottom', null]]);
  const health = rows.filter(row => row.type === 'capture-health');
  assert.deepEqual(health.map(row => [row.observations, row.frames, row.lastFrameIndex]),
    [[1, 1, 4], [3, 2, 6], [4, 2, 6], [5, 2, 6]]);
});
