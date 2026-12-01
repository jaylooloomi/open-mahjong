import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { isSelfDevelopedTable, startWindowsDashboard, widenPracticeCrop } from '../scripts/phase2-windows-dashboard.mjs';
import { passesPracticeAutomationGate } from '../src/phase3/practice-automation-gate.mjs';

async function listen(port) {
  const server = createServer();
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

const close = server => new Promise(resolve => server.close(resolve));

test('the launcher recognizes the local practice title and pads a tightly selected table inside the client', () => {
  assert.equal(isSelfDevelopedTable('台灣麻將｜Open Mahjong Phase Three - Google Chrome'), true);
  assert.equal(isSelfDevelopedTable('台灣麻將｜Open Mahjong Phase Three'), true);
  assert.equal(isSelfDevelopedTable('神來也麻將 - Google Chrome'), false);
  const target = { region: { x: 78, y: 116, width: 786, height: 787 }, layout: { clientWidth: 952, clientHeight: 959 } };
  assert.deepEqual(widenPracticeCrop(target).region, { x: 66, y: 104, width: 810, height: 811 });
  const whole = { ...target, region: { x: 0, y: 0, width: 952, height: 959 } };
  assert.deepEqual(widenPracticeCrop(whole), whole);
});

test('local practice input needs every screenshot and advice acceptance check', () => {
  const checks = Object.fromEntries(Array.from({ length: 6 }, (_, index) => [`P3-0${index + 1}`, { status: 'passed' }]));
  const report = { version: 1, checks };
  assert.equal(passesPracticeAutomationGate(report), true);
  assert.equal(passesPracticeAutomationGate({ ...report, version: 2 }), false);
  assert.equal(passesPracticeAutomationGate({ ...report, checks: { ...checks, 'P3-06': { status: 'skipped' } } }), false);
});

test('a launcher collision retries with a fresh loopback port without closing the old listener', async () => {
  const occupied = await listen(0);
  const busyPort = occupied.address().port;
  const calls = [];
  const journal = [];
  try {
    const dashboard = await startWindowsDashboard(({ port }) => {
      calls.push(port);
      return listen(port ?? busyPort);
    }, {}, { open: true, log: { record: entries => journal.push(...entries) } });
    try {
      assert.deepEqual(calls, [undefined, 0]);
      assert.notEqual(dashboard.address().port, busyPort);
      assert.equal(dashboard.address().address, '127.0.0.1');
      assert.equal(occupied.listening, true);
      const [{ at, ...retry }] = journal;
      assert.equal(journal.length, 1);
      assert.ok(Number.isFinite(Date.parse(at)));
      assert.deepEqual(retry, { type: 'session-retry', stage: 'dashboard-start', reason: 'port-in-use',
        port: busyPort, fallback: 'automatic-port' });
    } finally {
      await close(dashboard);
    }
  } finally {
    await close(occupied);
  }
});

test('only automatic launcher startup retries a busy default port', async () => {
  for (const [open, port, code] of [[false, undefined, 'EADDRINUSE'], [true, 43183, 'EADDRINUSE'],
    [true, 0, 'EADDRINUSE'], [true, undefined, 'EACCES']]) {
    const failure = Object.assign(new Error(code), { code });
    let calls = 0;
    const journal = [];
    await assert.rejects(startWindowsDashboard(async () => {
      calls++;
      throw failure;
    }, { port }, { open, log: { record: entries => journal.push(...entries) } }), error => error === failure);
    assert.equal(calls, 1);
    assert.deepEqual(journal, []);
  }
});
