import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { renderRoundFlow } from '../scripts/render-round-flow.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'open-mahjong-round-flow-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = join(root, 'events #1.json');
  const video = join(root, '短片 #1.mp4');
  const output = join(root, 'display', 'review.html');
  const bytes = 'Local fixture used to check the video digest and path.';
  const locator = { timeMs: 1000.125, frameIndex: 60, originalTimeMs: 51000.125, originalFrameIndex: 3060 };
  const doc = { schemaVersion: 1, source: { kind: 'video', sha256: createHash('sha256').update(bytes).digest('hex') },
    round: { id: 'round-1' }, events: [
      { type: 'round-start', sequence: 0, source: locator },
      { type: 'action-prompt-change', sequence: 1, source: locator, value: { visible: true, labels: ['操作 <文字>'] } },
      { type: 'round-end', sequence: 2, outcome: 'draw',
        source: { timeMs: 2500, frameIndex: 150, originalTimeMs: 52500, originalFrameIndex: 3150 } },
    ] };
  await writeFile(input, JSON.stringify(doc));
  await writeFile(video, bytes);
  return { input, video, output, doc };
}

test('exports an offline player with all events, tied locators and media URLs relative to the page', async t => {
  const { input, video, output } = await fixture(t);
  assert.deepEqual(await renderRoundFlow({ input, video, output }), { output, events: 3 });
  const page = await readFile(output, 'utf8');
  assert.match(page, /src="\.\.\/%E7%9F%AD%E7%89%87%20%231\.mp4"/u);
  assert.match(page, /href="\.\.\/events%20%231\.json" download/u);
  assert.match(page, /id="event-list"/u);
  assert.match(page, /requestVideoFrameCallback/u);
  assert.match(page, /\\u003c文字>/u);
  const embedded = JSON.parse(/<script id="flow-data" type="application\/json">(.*?)<\/script>/u.exec(page)[1]);
  assert.deepEqual(embedded.events.map(({ sequence, timeMs, originalFrameIndex }) => [sequence, timeMs, originalFrameIndex]),
    [[0, 1000.125, 3060], [1, 1000.125, 3060], [2, 2500, 3150]]);
  assert.match(embedded.events[1].title, /操作 <文字>/u);
  assert.deepEqual(embedded.anchors.map(anchor => anchor.sequence), [0, 2]);
  await assert.rejects(renderRoundFlow({ input, video, output }), { code: 'EEXIST' });
  assert.equal(await readFile(output, 'utf8'), page);
});

test('refuses mismatched media and ambiguous event sequences before creating a player', async t => {
  const { input, video, output, doc } = await fixture(t);
  const correct = await readFile(video);
  await writeFile(video, 'Other clip contents');
  await assert.rejects(renderRoundFlow({ input, video, output }), /does not match/u);
  await writeFile(video, correct);
  doc.events[1].sequence = doc.events[0].sequence;
  await writeFile(input, JSON.stringify(doc));
  await assert.rejects(renderRoundFlow({ input, video, output }), /duplicate sequence/u);
  await writeFile(input, JSON.stringify({ ...doc, events: undefined }));
  await assert.rejects(renderRoundFlow({ input, video, output }), /at least one event/u);
  await assert.rejects(stat(output), { code: 'ENOENT' });
});
