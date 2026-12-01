import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { replayAdviceFrames } from './phase3-verify-advice.mjs';
import { createPracticeDisplayModel } from '../src/phase3/practice-display-model.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const { values } = parseArgs({ options: { run: { type: 'string' }, report: { type: 'string' }, help: { type: 'boolean' } } });
if (values.help) {
  console.log('Usage: node scripts/verify-phase3-display-causality.mjs --run <native-capture-directory> --report <new-report.json>');
  process.exit(0);
}
assert.ok(values.run && values.report, 'Provide the Windows capture and a fresh report path.');
const directory = resolve(values.run);
const report = { version: 1, source: 'windows-practice-pixel-causality', passed: false };

try {
  const bytes = await readFile(join(directory, 'frames.ndjson'));
  report.framesJournalSha256 = digest(bytes);
  // The replayer consumes picture metadata and image files only.
  const rows = bytes.toString('utf8').trim().split(/\r?\n/u).map(JSON.parse);
  assert.ok(rows[0]?.source === 'windows-physical-practice' && rows.at(-1)?.type === 'native.end' &&
    rows.at(-1).failure === null, 'A completed original Windows run is required.');
  const pictures = rows.filter(row => row.type === 'frame').map(row => row.frame);
  assert.ok(pictures.length >= 12, 'A complete sequence of original captures is required.');
  report.frames = pictures.length;
  const start = pictures[0].observedAtMs;
  async function* frames(count) {
    let previousIndex = -1;
    for (const image of pictures.slice(0, count)) {
      const { width, height } = image.source;
      assert.ok(Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0 &&
        image.index > previousIndex && /^frames\/\d{6,}\.ppm$/u.test(image.image), 'Invalid recorded image geometry or path.');
      previousIndex = image.index;
      const frame = await readFile(join(directory, image.image));
      const header = Buffer.from(`P6\n${width} ${height}\n255\n`);
      assert.ok(digest(frame) === image.sha256 && frame.subarray(0, header.length).equals(header) &&
        frame.length - header.length === width * height * 3, 'Image integrity or format mismatch.');
      yield { id: image.index, atMs: image.observedAtMs - start, width, height, rgb: frame.subarray(header.length) };
    }
  }

  async function trace(count) {
    let at = 0;
    const model = createPracticeDisplayModel({ now: () => at });
    const projections = [];
    await replayAdviceFrames(frames(count), { onFrame(record) {
      at = record.frame.observedAtMs;
      const state = model.observe(record);
      projections.push({ hash: digest(JSON.stringify(state)), status: state.status, advice: Boolean(state.decision),
        privateHandsHidden: state.seats.filter(seat => seat.position !== 'bottom').every(seat => seat.hand === null) });
    } });
    return projections;
  }
  const first = await trace(pictures.length);
  assert.deepEqual(await trace(pictures.length), first, 'Repeated screen-only projection changed.');
  const lastPrefixDecision = first.slice(0, Math.floor(first.length * 0.8)).findLastIndex(state => state.advice);
  assert.ok(lastPrefixDecision >= 0, 'The replay must include an own-turn decision before the held-back stream.');
  const prefix = lastPrefixDecision + 1;
  assert.deepEqual(await trace(prefix), first.slice(0, prefix), 'Later captures altered an earlier projection.');
  assert.ok(first.every(state => state.privateHandsHidden), 'A hidden opponent rack appeared in the projection.');
  report.checkedPrefix = prefix;
  report.decisions = first.filter(state => state.advice).length;
  report.settlement = first.some(state => state.status === 'settlement');
  assert.ok(report.settlement, 'A visible settlement is required.');
  report.passed = true;
} catch (error) {
  report.error = error.message;
  process.exitCode = 1;
}
await writeFile(resolve(values.report), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify(report));
