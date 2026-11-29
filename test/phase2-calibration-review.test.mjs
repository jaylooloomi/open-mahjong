import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { collectCalibrationReview, draftCalibrationReview } from '../src/phase2/phase2-calibration-review.mjs';
import { CALIBRATION_RULESET, compileRiskCalibration } from '../src/phase2/phase2-calibration.mjs';

const run = promisify(execFile);
const digest = data => createHash('sha256').update(data).digest('hex');
const encode = value => Buffer.from(JSON.stringify(value) + '\n');
const reviewScript = fileURLToPath(new URL('../scripts/phase2-calibration-review.mjs', import.meta.url));
const calibrateScript = fileURLToPath(new URL('../scripts/phase2-calibrate.mjs', import.meta.url));

function fullHand(tiles) {
  return { hand: tiles.split(' '), melds: [] };
}

function fixture() {
  const decisions = ['train', 'holdout'].map(split => ({
    split, matchId: `synthetic-${split}`, roundId: 'east-1', turnId: 'turn-1',
    source: { sha256: digest(split), frameIndex: 25 },
    publicState: { selfSeat: 'bottom', remainingTiles: 54, openMelds: [0, null, 0, 0] },
    candidates: ['1m', 'E', '2s'],
    seats: {
      bottom: fullHand('1m 2m 3m 1p 2p 3p 7p 8p 9p 4s 5s 6s 2s E E C F'),
      left: fullHand('4p 5p 6p 1s 2s 3s 4s 5s 6s 7s 8s 9s S S S W'),
      top: fullHand('1m 2m 3m 4m 5m 6m 7m 8m 9m 4p 5p 6p 1s 2s 3s N'),
      right: fullHand('1m 2m 3m 4m 5m 6m 7m 8m 9m 1p 2p 3p 7p 8p 9p E'),
    },
  }));
  return { schemaVersion: 1, ruleset: CALIBRATION_RULESET, dataKind: 'synthetic', decisions };
}

function fillSyntheticReview(sheet) {
  for (const row of sheet.reviews) {
    row.review = { reviewer: '測試人員', evidence: '合成資料，已核對完整手牌及限制。', unknownReason: null };
    row.labels.opponents = {
      left: { waits: ['W'], legalWins: ['W'] },
      top: { waits: ['N'], legalWins: ['N'] },
      right: { waits: ['E'], legalWins: [] },
    };
    row.labels.nextSeatCalls = ['1m'];
  }
  return sheet;
}

test('draft binds same-frame evidence and leaves all label fields blank for human review', () => {
  const source = encode(fixture());
  const sheet = draftCalibrationReview(source);
  assert.equal(sheet.sourceBundleSha256, digest(source));
  assert.deepEqual(sheet.reviews[0].suggestedWaits, { left: ['W'], top: ['N'], right: ['E'] });
  assert.deepEqual(sheet.reviews[0].labels, {
    source: sheet.reviews[0].source,
    opponents: Object.fromEntries(['left', 'top', 'right'].map(position => [position, { waits: null, legalWins: null }])),
    nextSeatCalls: null,
  });
  assert.throws(() => collectCalibrationReview(source, sheet), /審閱者及核對依據/u);

  fillSyntheticReview(sheet);
  sheet.reviews[0].labels.opponents.right.legalWins = null;
  assert.throws(() => collectCalibrationReview(source, sheet), /無法確認的原因/u);
  sheet.reviews[0].review.unknownReason = '合成範例未提供過水胡的合法狀態。';
  const data = collectCalibrationReview(source, sheet);
  assert.equal(data.dataKind, 'synthetic');
  assert.equal(data.sourceBundleSha256, digest(source));
  assert.equal(data.decisions[0].labels.opponents.right.legalWins, null);
  assert.deepEqual(data.decisions[1].labels.opponents.right.legalWins, []);
  assert.deepEqual(data.decisions[0].candidates, ['1m', 'E', '2s']);
  assert.deepEqual(data.decisions[0].publicState.openMelds, [0, null, 0, 0]);
  assert.equal(data.decisions[0].review.reviewer, '測試人員');
  assert(!Object.hasOwn(data.decisions[0], 'seats'));
});

test('rejects partial hands, invalid inventory or candidates, label contradictions, and provenance changes', () => {
  function invalidSource(change) {
    const data = fixture();
    change(data.decisions[0]);
    return () => draftCalibrationReview(encode(data));
  }
  assert.throws(invalidSource(record => { record.seats.left.hand = null; }), /完整手牌/u);
  assert.throws(invalidSource(record => { record.seats.bottom.hand.fill('E', 0, 2); }), /超過四張/u);
  assert.throws(invalidSource(record => { delete record.candidates; }), /明列本人可合法捨出/u);
  assert.throws(invalidSource(record => { record.candidates = ['N']; }), /明列本人可合法捨出/u);

  const source = encode(fixture());
  function invalidReview(change) {
    const sheet = fillSyntheticReview(draftCalibrationReview(source));
    change(sheet);
    return () => collectCalibrationReview(source, sheet);
  }
  assert.throws(invalidReview(sheet => { sheet.dataKind = 'observed'; }), /資料類型/u);
  assert.throws(invalidReview(sheet => { sheet.reviews[0].labels.source.frameIndex++; }), /來源識別/u);
  assert.throws(invalidReview(sheet => { sheet.reviews[0].seats.right.hand[0] = '9s'; }), /同幀資料有變更/u);
  assert.throws(invalidReview(sheet => { sheet.reviews[0].labels.opponents.right.waits = []; }), /正常牌型/u);
  assert.throws(invalidReview(sheet => { sheet.reviews[0].labels.opponents.right.legalWins = ['1m']; }), /屬於其等待牌/u);
  assert.throws(invalidReview(sheet => { sheet.reviews[0].labels.nextSeatCalls = ['E']; }), /符合候選及其同幀手牌/u);
  const reviewed = fillSyntheticReview(draftCalibrationReview(source));
  assert.throws(() => collectCalibrationReview(Buffer.concat([source, Buffer.from(' ')]), reviewed), /來源摘要/u);

  const contaminated = fixture();
  contaminated.decisions[1].source.sha256 = contaminated.decisions[0].source.sha256;
  const contaminatedBytes = encode(contaminated);
  assert.throws(() => collectCalibrationReview(contaminatedBytes,
    fillSyntheticReview(draftCalibrationReview(contaminatedBytes))), /同一來源/u);
});

test('reviewed calibration preserves aligned locators and fits the same model directly or via the saved dataset', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'open-mahjong-review-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const [source, draft, reviewed, dataset, model, direct] = ['source', 'draft', 'reviewed', 'dataset', 'model', 'direct']
    .map(file => join(directory, file + '.json'));
  const data = fixture();
  const alignment = { syncReview: { evidence: 'synthetic exact witness' },
    views: { right: { sourceSha256: digest('right'), frameIndex: 17, timeMs: 250 } } };
  data.decisions[0].alignment = alignment;
  await writeFile(source, encode(data));
  const call = (script, ...args) => run(process.execPath, [script, ...args]);
  await call(reviewScript, 'draft', source, draft);
  const sheet = fillSyntheticReview(JSON.parse(await readFile(draft, 'utf8')));
  assert.deepEqual(sheet.reviews[0].alignment, alignment);
  const originalSource = await readFile(source);
  const tampered = structuredClone(sheet);
  tampered.reviews[0].alignment.views.right.frameIndex++;
  assert.throws(() => collectCalibrationReview(originalSource, tampered), /同幀資料有變更/u);
  await writeFile(reviewed, encode(sheet));
  await call(reviewScript, 'collect', source, reviewed, dataset);
  assert.deepEqual(JSON.parse(await readFile(dataset, 'utf8')).decisions[0].alignment, alignment);
  await call(calibrateScript, dataset, model);
  await call(reviewScript, 'fit', source, reviewed, direct);
  assert.deepEqual(await readFile(direct), await readFile(model));
  const artifact = JSON.parse(await readFile(model, 'utf8'));
  assert.equal(artifact.dataKind, 'synthetic');
  assert.equal(artifact.splitSizes.train.decisions, 1);
  assert.equal(artifact.splitSizes.holdout.decisions, 1);
  assert.throws(() => compileRiskCalibration(artifact), /觀測模型/u);
  await assert.rejects(call(reviewScript, 'collect', source, reviewed, dataset), /EEXIST/u);
  await assert.rejects(call(reviewScript, 'fit', source, reviewed, direct), /EEXIST/u);
});
