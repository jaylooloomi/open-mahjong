import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPracticeWindowLive } from '../src/phase3/practice-live.mjs';

const region = { x: 0, y: 0, width: 40, height: 50 };
const rgb = Buffer.alloc(region.width * region.height * 3, 30).toString('base64');
const seats = ['bottom', 'left', 'top', 'right'].map(position => ({ position, hand: null, discards: null, melds: null, flowers: null }));
const observation = { state: { observation: 'unknown', seats, issues: [] }, signals: { gap: true } };

test('the Windows practice pipeline consumes frame pixels and sends an opted-in menu click once', async t => {
  let time = 100;
  let ticks = 0;
  let family = 'menu';
  const clicks = [];
  const worker = {
    async request(command) {
      if (command.op === 'capture') return { tickMs: 500 + ++ticks, rgb,
        geometry: { processId: 11, version: 'board', foreground: true, width: region.width, height: region.height, left: 0, top: 0 } };
      assert.equal(command.op, 'click');
      clicks.push(command);
      return { x: command.x, y: command.y, tickMs: 500 + ticks };
    },
    close() {},
  };
  const live = createPracticeWindowLive({ handle: 60, processId: 11, region, worker, now: () => time,
    observe(frame) {
      assert.equal(frame.data[0], 30);
      return { observation, river: null, view: { family, board: region,
        controls: family === 'menu' ? [{ action: 'play', label: '我要打麻將！', state: 'enabled', clickPoint: { x: 9, y: 18 },
          bounds: { x: 4, y: 10, width: 8, height: 10 } }] : [] } };
    } });
  t.after(() => live.close());
  async function next() { time += 90; return live.tick(); }
  await next(); await next();
  assert.equal(clicks.length, 0);
  live.setAutoEnabled(true);
  await next();
  const dispatched = await next();
  assert.equal(dispatched.action.performed, true);
  assert.equal(clicks[0].clickMode, 'window');
  assert.deepEqual([clicks[0].x, clicks[0].y], [9, 18]);
  family = 'unknown';
  await next();
  family = 'menu';
  const repeated = await next();
  assert.equal(clicks.length, 1);
  assert.equal(repeated.action.reason, 'practice-waiting-for-visible-change');
});

test('a replacement practice source keeps globally unique frame and table evidence indices', async t => {
  let tickMs = 100;
  const live = createPracticeWindowLive({ handle: 60, processId: 11, region, initialFrameIndex: 37,
    worker: {
      async request() {
        return { tickMs: tickMs++, rgb,
          geometry: { processId: 11, version: 'board', foreground: true, width: region.width, height: region.height } };
      },
      close() {},
    },
    observe: () => ({ observation, river: null, view: { family: 'unknown', board: null, controls: [] } }),
  });
  t.after(() => live.close());
  for (const index of [37, 38]) {
    const { frame, table } = await live.tick();
    assert.equal(frame.frameIndex, index);
    assert.equal(table.source.frameIndex, index);
  }
});

test('window observation buffers only one capture and drops it before switching modes', async t => {
  let time = 500;
  const requests = [];
  const live = createPracticeWindowLive({ handle: 60, processId: 11, region, captureMode: 'window',
    now: () => time,
    worker: {
      async request(command) {
        assert.equal(command.op, 'capture');
        requests.push(command.captureMode);
        time += 100;
        return { tickMs: time, rgb,
          geometry: { processId: 11, version: 'board', foreground: false, width: region.width, height: region.height } };
      },
      close() {},
    },
    observe: () => ({ observation, river: null, view: { family: 'unknown', board: null, controls: [] } }),
    async onObservation({ frame }) {
      if (frame.frameIndex !== 0) return;
      await Promise.resolve();
      assert.deepEqual(requests, ['window', 'window']);
    },
  });
  t.after(() => live.close());
  assert.equal((await live.tick()).frame.frameIndex, 0);
  await live.discardBufferedCapture();
  assert.deepEqual(requests, ['window', 'window']);
  live.setCaptureMode('screen');
  assert.equal((await live.tick()).frame.frameIndex, 2);
  assert.deepEqual(requests, ['window', 'window', undefined]);
});
