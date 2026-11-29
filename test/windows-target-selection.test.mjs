import assert from 'node:assert/strict';
import { test } from 'node:test';
import { listWindowsTargets, resolveWindowsTarget } from '../src/phase2/windows-target-selection.mjs';

const first = { handle: 18, processId: 410, title: '台灣麻將 — Chrome', clientWidth: 1280, clientHeight: 720, dpi: 120 };
const second = { ...first, handle: 22, processId: 411, title: 'Mahjong' };
const crop = { x: 120, y: 82, width: 900, height: 560 };

function fixture(targets, describedTarget) {
  const calls = [];
  const worker = {
    async request(command) {
      calls.push(command);
      if (command.op === 'list-targets') return { targets };
      assert.equal(command.op, 'describe-target');
      return describedTarget ?? targets.find(target => target.handle === command.handle);
    },
  };
  return { calls, worker };
}

test('enumerates visible target metadata and accepts an empty list', async () => {
  const { calls, worker } = fixture([first, second]);
  assert.deepEqual(await listWindowsTargets({ worker }), [first, second]);
  assert.deepEqual(calls, [{ op: 'list-targets' }]);
  assert.deepEqual(await listWindowsTargets(fixture([])), []);
});

test('resolves the exact Unicode title, pins HWND and PID, and keeps the explicit crop', async () => {
  const { calls, worker } = fixture([first, second]);
  assert.deepEqual(await resolveWindowsTarget({ title: first.title, region: crop }, { worker }), { ...first, region: crop });
  assert.deepEqual(calls, [
    { op: 'list-targets' },
    { op: 'describe-target', handle: first.handle, processId: first.processId },
  ]);
});

test('does not match a title prefix, different case, unknown title, or absent windows', async () => {
  const { calls, worker } = fixture([first, second]);
  for (const title of ['台灣麻將', 'mahjong', 'app not shown']) {
    await assert.rejects(resolveWindowsTarget({ title, wholeClient: true }, { worker }), /No visible window has that exact title/);
  }
  await assert.rejects(resolveWindowsTarget({ title: first.title, wholeClient: true }, fixture([])), /No visible window/);
  assert.deepEqual(calls, Array.from({ length: 3 }, () => ({ op: 'list-targets' })));
});

test('rejects ambiguous titles even when a PID was supplied', async () => {
  const { calls, worker } = fixture([first, { ...second, title: first.title }]);
  await assert.rejects(resolveWindowsTarget({ title: first.title, processId: first.processId, wholeClient: true }, { worker }), /Multiple windows/);
  assert.deepEqual(calls, [{ op: 'list-targets' }]);
});

test('resolves an explicit handle with a whole-client rectangle in physical pixels', async () => {
  const { calls, worker } = fixture([first]);
  assert.deepEqual(await resolveWindowsTarget({ handle: first.handle, wholeClient: true }, { worker }), {
    ...first, region: { x: 0, y: 0, width: first.clientWidth, height: first.clientHeight },
  });
  assert.deepEqual(calls, [{ op: 'describe-target', handle: first.handle, processId: 0 }]);
});

test('keeps a signed native HWND unchanged from enumeration and explicit selection', async () => {
  const signed = { ...first, handle: -2147418112 };
  const { calls, worker } = fixture([signed]);
  assert.deepEqual(await listWindowsTargets({ worker }), [signed]);
  assert.deepEqual(await resolveWindowsTarget({ title: signed.title, region: crop }, { worker }), { ...signed, region: crop });
  assert.deepEqual(await resolveWindowsTarget({ handle: signed.handle, processId: signed.processId, region: crop }, { worker }),
    { ...signed, region: crop });
  assert.deepEqual(calls.slice(-2), Array.from({ length: 2 }, () => ({
    op: 'describe-target', handle: signed.handle, processId: signed.processId,
  })));
});

test('rejects invalid or competing selectors and region options before consulting Windows', async () => {
  const { calls, worker } = fixture([first]);
  for (const options of [
    { region: crop }, { title: ' ', region: crop }, { title: first.title, handle: first.handle, region: crop },
    { handle: 0, region: crop }, { handle: first.handle, processId: -1, region: crop }, { handle: first.handle },
    { handle: first.handle, region: crop, wholeClient: true }, { handle: first.handle, wholeClient: 'true' },
    { handle: first.handle, region: { ...crop, y: -1 } }, { handle: first.handle, region: { ...crop, height: 0 } },
    { handle: first.handle, region: { ...crop, width: 4096, height: 2160 } },
  ]) await assert.rejects(resolveWindowsTarget(options, { worker }), TypeError);
  assert.deepEqual(calls, []);
});

test('rejects oversize clients and explicit crops extending outside the current client', async () => {
  const large = { ...first, clientWidth: 4096, clientHeight: 2160 };
  await assert.rejects(resolveWindowsTarget({ handle: first.handle, wholeClient: true }, fixture([large])), /too large/);
  await assert.rejects(resolveWindowsTarget({ handle: first.handle, region: { ...crop, x: 400 } }, fixture([first])), /capture-region-outside-client/);
  assert.deepEqual(await resolveWindowsTarget({ handle: first.handle, region: crop }, fixture([large])), { ...large, region: crop });
});

test('fails closed when a target PID or caption changes at selection time', async () => {
  await assert.rejects(resolveWindowsTarget({ title: first.title, processId: second.processId, region: crop }, fixture([first])), /window-identity-changed/);
  for (const described of [{ ...first, processId: second.processId }, { ...first, title: second.title }, second]) {
    await assert.rejects(resolveWindowsTarget({ title: first.title, region: crop }, fixture([first], described)), /window-identity-changed/);
  }
  await assert.rejects(resolveWindowsTarget({ handle: first.handle, processId: first.processId, region: crop },
    fixture([first], { ...first, processId: second.processId })), /window-identity-changed/);
});
