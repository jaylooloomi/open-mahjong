import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWindowsWindowSource, windowsRegionReselectionRequired } from '../src/phase2/windows-source.mjs';

if (process.platform !== 'win32') throw new Error('This integration check requires an interactive Windows desktop.');
const powershell = process.env.SystemRoot + '/System32/WindowsPowerShell/v1.0/powershell.exe';
const fixture = fileURLToPath(new URL('../test/fixtures/windows-capture-fixture.ps1', import.meta.url));
const image = process.argv[2] && resolve(process.argv[2]);
const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-File', fixture, ...(image ? ['-ImagePath', image] : [])],
  { windowsHide: true });
const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
const received = [];
let fixtureError = '';
child.stderr.setEncoding('utf8');
child.stderr.on('data', data => { fixtureError += data; });
child.stdin.on('error', error => { fixtureError += error.message; });
lines.on('line', line => received.push(line));

async function waitFor(phrase, { since = 0, exact = false } = {}) {
  for (let retries = 0; retries < 125; retries++) {
    const match = received.slice(since).find(line => exact ? line === phrase : line.startsWith(phrase));
    if (match) return match;
    if (fixtureError || child.exitCode !== null) break;
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  throw new Error(`Did not receive ${phrase}: ${fixtureError || received.join(', ')}`);
}

async function command(input) {
  const since = received.length;
  child.stdin.write(input + '\n');
  await waitFor('done ' + input, { since, exact: true });
}

const records = [];
const region = { x: 12, y: 8, width: 280, height: 196 };
const slotBounds = [100 - region.x, 140 - region.y, 40, 45];
const tileCenter = { x: 120 - region.x, y: 162 - region.y };
const choice = (turnId, deadlineAtMs = performance.now() + 500) => {
  return { runId: 'controlled-desktop', matchId: 'fixture', roundId: 'fixture-round', turnId, bounds: slotBounds,
    tile: '1m', deadlineAtMs };
};
let source;
try {
  const [handle, width, height, monitorCount] = (await waitFor('ready ')).slice(6).split(' ').map(Number);
  if (image) {
    const { createWindowsPhaseTwoLive } = await import('../src/phase2/windows-live.mjs');
    source = createWindowsPhaseTwoLive({ handle, processId: child.pid, region: { x: 0, y: 0, width, height } });
    const first = await source.tick();
    assert.ok(first.frame, first.blocked);
    assert.equal(first.armed, false);
    assert.equal(first.action, null);
    const table = first.messages.at(-1);
    assert.equal(table.turn.canDiscard, true);
    assert.equal(table.turn.candidateSlots.length, 17);
    assert.equal(table.turn.candidateSlots.every(slot => slot.tile), true);
    assert.ok(first.decision?.recommendedSlotId);
    assert.equal(first.decision.candidates.length, 17);
    const firstRecommendationMs = first.decision.computedAtMs - first.frame.observedAtMs;
    assert.ok(firstRecommendationMs < 5000);
    const selected = table.turn.candidateSlots.find(slot => slot.id === first.decision.recommendedSlotId);
    records.push({ name: 'original-board-frame-via-Windows', slots: first.decision.candidates.length,
      recommendation: selected.tile, dpi: first.frame.geometry.dpi, geometryVersion: first.frame.geometry.version,
      firstRecommendationMs });
    source.setAutoEnabled(true);
    const controlled = await source.tick();
    assert.equal(controlled.action?.performed, true, controlled.action?.reason);
    assert.equal(controlled.action.tile, selected.tile);
    const [x, y, w, h] = selected.bounds;
    const observedClick = await waitFor('clicked ');
    assert.equal(observedClick, `clicked ${x + Math.floor(w / 2)} ${y + Math.floor(h / 2)}`);
    const next = await source.tick();
    assert.notEqual(next.action?.performed, true);
    assert.equal(received.filter(line => line.startsWith('clicked ')).length, 1);
    records.push({ name: 'one-verified-recommendation-click', tile: controlled.action.tile, observedClick,
      windowPoint: controlled.action.screenPoint, followup: next.action?.reason ?? 'no-current-advice' });
    await command('close');
    const blocked = await source.tick();
    assert.equal(blocked.armed, false);
    assert.equal(blocked.decision, null);
    assert.equal(blocked.action, null);
    assert.deepEqual(blocked.messages[0].gap, { status: 'open' });
    records.push({ name: 'window-loss-publishes-gap-and-disarms' });
    console.log(JSON.stringify({ passed: true, target: 'local-WinForms-displaying-known-board-frame', cases: records }, null, 2));
  } else {
    source = createWindowsWindowSource({ handle, processId: child.pid, region });
    const frame = await source.capture();
    assert.equal(frame.geometry.foreground, true, 'Fixture must own the foreground for an input test.');
    const offset = (tileCenter.x + tileCenter.y * region.width) * 3;
    assert.deepEqual([...frame.data.slice(offset, offset + 3)], [250, 229, 177]);
    assert.deepEqual([...frame.data.slice(0, 3)], [18, 73, 138]);
    records.push({ name: 'real-client-RGB-with-inset-crop', dpi: frame.geometry.dpi, region });
    assert.equal((await source.click(frame, choice('off'))).reason, 'automation-off');
    source.setAutoEnabled(true);
    assert.equal((await source.click(frame, choice('expired', performance.now() - 1))).reason, 'click-deadline-passed');
    records.push({ name: 'disabled-and-expired-refused' });

    const beforeMove = await source.capture();
    await command('move');
    const moveRefusal = await source.click(beforeMove, choice('moved'));
    assert.equal(moveRefusal.performed, false);
    assert.ok(['click-target-not-current', 'click-deadline-passed'].includes(moveRefusal.reason), moveRefusal.reason);
    const afterMove = await source.capture();
    assert.notEqual(afterMove.geometry.version, beforeMove.geometry.version);
    assert.equal(afterMove.geometry.left - beforeMove.geometry.left, 47);
    assert.equal((await source.click(beforeMove, choice('superseded'))).reason, 'frame-not-current');
    records.push({ name: 'move-and-supersession-refused', movementX: 47, reason: moveRefusal.reason });

    if (monitorCount >= 2) {
      await command('other-monitor');
      let other;
      let reselected = false;
      try { other = await source.capture(); }
      catch (error) {
        assert.equal(error.message, windowsRegionReselectionRequired);
        await assert.rejects(source.capture(), { message: windowsRegionReselectionRequired });
        source.close();
        source = createWindowsWindowSource({ handle, processId: child.pid, region });
        other = await source.capture();
        reselected = true;
      }
      assert.notEqual(other.geometry.version.split(':').at(-1), afterMove.geometry.version.split(':').at(-1));
      assert.deepEqual([...other.data.slice(offset, offset + 3)], [250, 229, 177]);
      assert.equal(reselected, ['clientWidth', 'clientHeight', 'dpi', 'monitorScale']
        .some(key => other.geometry[key] !== afterMove.geometry[key]));
      if (reselected) source.setAutoEnabled(true);
      assert.equal((await source.click(afterMove, choice('old-monitor'))).reason, 'frame-not-current');
      records.push({ name: 'monitor-transition-and-old-geometry-refused',
        firstDpi: afterMove.geometry.dpi, secondDpi: other.geometry.dpi, firstScale: afterMove.geometry.monitorScale,
        secondScale: other.geometry.monitorScale, reselected });
    }

    const beforeResize = await source.capture();
    await command('resize-client');
    const resizeRefusal = await source.click(beforeResize, choice('resized'));
    assert.equal(resizeRefusal.performed, false);
    assert.ok([windowsRegionReselectionRequired, 'click-deadline-passed'].includes(resizeRefusal.reason), resizeRefusal.reason);
    assert.equal(received.filter(line => line.startsWith('clicked ')).length, 0);
    await assert.rejects(source.capture(), { message: windowsRegionReselectionRequired });
    await command('restore-client');
    await assert.rejects(source.capture(), { message: windowsRegionReselectionRequired });
    source.close();
    const { clientWidth, clientHeight, dpi } = beforeResize.geometry;
    const staleDpiSource = createWindowsWindowSource({ handle, processId: child.pid, region,
      layout: { clientWidth, clientHeight, dpi: dpi + 24 } });
    try { await assert.rejects(staleDpiSource.capture(), { message: windowsRegionReselectionRequired }); }
    finally { staleDpiSource.close(); }
    source = createWindowsWindowSource({ handle, processId: child.pid, region, layout: { clientWidth, clientHeight, dpi } });
    assert.equal((await source.click(await source.capture(), choice('reselected'))).reason, 'automation-off');
    source.setAutoEnabled(true);
    records.push({ name: 'resize-and-stale-selected-dpi-require-explicit-reselection',
      clientWidth, clientHeight, dpi, reason: resizeRefusal.reason, noClicksBeforeReselection: true });

    await command('defocus');
    const unfocused = await source.capture();
    assert.equal(unfocused.geometry.foreground, false);
    assert.equal((await source.click(unfocused, choice('unfocused'))).reason, 'frame-not-current');
    await command('uncover');
    records.push({ name: 'unfocused-uncovered-capture-permits-observation-only' });

    await command('cover');
    await assert.rejects(source.capture(), /capture-region-occluded/);
    await command('uncover');
    await command('minimize');
    await assert.rejects(source.capture(), /window-hidden-or-minimized/);
    await command('restore');
    records.push({ name: 'covered-and-minimized-refused' });

    const beforeMutation = await source.capture();
    await command('mutate');
    assert.equal((await source.click(beforeMutation, choice('changed-tile'))).reason, 'click-frame-pixels-changed');
    await command('restore-tile');
    const beforeBoardChange = await source.capture();
    await command('mutate-board');
    assert.equal((await source.click(beforeBoardChange, choice('changed-board'))).reason, 'click-frame-pixels-changed');
    await command('restore-board');
    records.push({ name: 'changed-tile-or-table-refused' });

    const beforeCancel = await source.capture();
    const cancelled = source.click(beforeCancel, choice('cancelled'));
    source.setAutoEnabled(false);
    assert.equal((await cancelled).reason, 'cancelled');
    records.push({ name: 'disabling-cancels-pending-input' });

    source.setAutoEnabled(true);
    const current = await source.capture();
    const selected = choice('current');
    const action = await source.click(current, selected);
    assert.equal(action.performed, true, action.reason);
    assert.deepEqual(action.screenPoint, { x: current.geometry.left + tileCenter.x, y: current.geometry.top + tileCenter.y });
    assert.equal(await waitFor('clicked '), 'clicked 120 162');
    assert.equal((await source.click(await source.capture(), selected)).reason, 'already-clicked');
    assert.equal(received.filter(line => line.startsWith('clicked ')).length, 1);
    records.push({ name: 'one-real-click-at-verified-tile-center', action });

    await command('close');
    await assert.rejects(source.capture(), /window-identity-changed/);
    records.push({ name: 'closed-window-refused' });
    console.log(JSON.stringify({ passed: true, target: 'local-WinForms-board', cases: records }, null, 2));
  }
} catch (error) {
  console.error(JSON.stringify({ completedCases: records.map(record => record.name), recentFixtureMessages: received.slice(-8) }));
  throw error;
} finally {
  source?.close();
  lines.close();
  if (child.exitCode === null) child.kill();
}
