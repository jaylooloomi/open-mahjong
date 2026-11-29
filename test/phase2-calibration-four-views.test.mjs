import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { prepareFourViewCalibrationInput } from '../src/phase2/phase2-calibration-four-views.mjs';
import { draftCalibrationReview } from '../src/phase2/phase2-calibration-review.mjs';
import { CALIBRATION_RULESET, CALIBRATION_SEATS, compileRiskCalibration } from '../src/phase2/phase2-calibration.mjs';

const encode = value => Buffer.from(JSON.stringify(value) + '\n');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const run = promisify(execFile);
const script = fileURLToPath(new URL('../scripts/phase2-calibration-four-views.mjs', import.meta.url));
const reviewScript = fileURLToPath(new URL('../scripts/phase2-calibration-review.mjs', import.meta.url));
const rotations = {
  bottom: ['bottom', 'left', 'top', 'right'], left: ['left', 'top', 'right', 'bottom'],
  top: ['top', 'right', 'bottom', 'left'], right: ['right', 'bottom', 'left', 'top'],
};
const hands = {
  bottom: '1m 2m 3m 1p 2p 3p 7p 8p 9p 4s 5s 6s 2s E E C'.split(' '),
  left: '4p 5p 6p 1s 2s 3s 4s 5s 6s 7s 8s 9s S S S W F'.split(' '),
  top: '1m 2m 3m 4m 5m 6m 7m 8m 9m 4p 5p 6p 1s 2s 3s N'.split(' '),
  right: '1m 2m 3m 4m 5m 6m 7m 8m 9m 1p 2p 3p 7p 8p 9p E'.split(' '),
};
const discards = { bottom: ['8p', '3s'], left: ['3m'], top: [], right: ['F', '6p'] };

function fixture() {
  const files = new Map();
  const manifest = { schemaVersion: 1, ruleset: CALIBRATION_RULESET, dataKind: 'synthetic', matches: [], decisions: [] };
  for (const split of ['train', 'holdout']) {
    const views = {};
    const anchors = {};
    for (const [index, owner] of CALIBRATION_SEATS.entries()) {
      const video = split + '-' + owner + '-synthetic-recording.bin';
      const snapshotFile = split + '-' + owner + '-snapshots.json';
      const bytes = Buffer.from('Synthetic recording identity: ' + video);
      files.set(video, bytes);
      const names = rotations[owner];
      const state = { observation: 'table', activeSeat: CALIBRATION_SEATS[names.indexOf('left')],
        remainingTiles: 36, issues: [], seats: names.map((canonical, local) => ({
          position: CALIBRATION_SEATS[local], hand: local === 0 ? hands[owner] : null,
          concealedCount: local === 0 ? hands[owner].length : null, flowers: [], melds: local === 0 ? [] : null,
          discards: [...discards[canonical]], visibleMeldGroups: 0,
        })) };
      if (owner === 'left') {
        // Preserve one unknown public input even when every other view reads it.
        state.seats[1].visibleMeldGroups = null;
        state.issues.push({ path: '/seats/1/visibleMeldGroups', reason: 'hidden' });
        // A known-looking but explicitly occluded second tile must not be used.
        state.seats[2].discards[1] = 'N';
        state.issues.push({ path: '/seats/2/discards/1', reason: 'occluded' });
      }
      if (owner === 'top') {
        state.seats[3].discards = ['9m'];
        state.issues.push({ path: '/seats/3/discards', reason: 'occluded' });
      }
      const source = { frameIndex: 25 + index * 10, timeMs: 850 + index * 333 };
      const roundId = 'local-' + owner;
      const document = { schemaVersion: 1, source: { name: video, kind: 'video', sha256: digest(bytes) },
        rounds: [{ id: roundId, start: null, end: null, outcome: 'unknown', status: 'partial', firstSnapshot: 0, lastSnapshot: 0 }],
        snapshots: [{ sequence: 0, source, roundId, state }], revisions: [] };
      const snapshot = encode(document);
      files.set(snapshotFile, snapshot);
      views[owner] = { video, snapshotFile, snapshotSha256: digest(snapshot) };
      anchors[owner] = { ...source, roundId, syncEvidence: '同一事件的合成視角 ' + owner };
    }
    const matchId = 'synthetic-' + split;
    manifest.matches.push({ matchId, split, views });
    manifest.decisions.push({ matchId, roundId: 'east-1', turnId: 'turn-5', selfSeat: 'left', candidates: ['4p', 'F'], anchors,
      syncReview: { reviewer: '同步測試者', eventId: 'synthetic-event-5', evidence: '核對四個合成畫格。' },
      candidateReview: { reviewer: '合法性測試者', evidence: '合成資料的合法候選清單。' } });
  }
  const load = ({ video, snapshotFile }) => ({ videoSha256: digest(files.get(video)), snapshotBytes: files.get(snapshotFile) });
  function changeView(owner, edit) {
    const view = manifest.matches[0].views[owner];
    const snapshot = JSON.parse(files.get(view.snapshotFile));
    edit(snapshot.snapshots[0].state, snapshot);
    const bytes = encode(snapshot);
    files.set(view.snapshotFile, bytes);
    view.snapshotSha256 = digest(bytes);
  }
  return { manifest, files, load, changeView, prepare: () => prepareFourViewCalibrationInput(encode(manifest), load) };
}

test('aligned four recordings use only their own hands and preserve resulting provenance and unknown public fields', async () => {
  const input = fixture();
  const bundle = await input.prepare();
  assert.equal(bundle.dataKind, 'synthetic');
  assert.equal(bundle.fourViewManifestSha256, digest(encode(input.manifest)));
  assert.equal(bundle.decisions.length, 2);
  const row = bundle.decisions[0];
  assert.deepEqual(Object.fromEntries(Object.entries(row.seats).map(([seat, evidence]) => [seat, evidence.hand])), hands);
  assert.deepEqual(row.publicState, { selfSeat: 'left', remainingTiles: 36, openMelds: [0, 0, null, 0] });
  assert.equal(row.source.sha256, digest(input.files.get(input.manifest.matches[0].views.left.video)));
  assert.equal(row.source.frameIndex, input.manifest.decisions[0].anchors.left.frameIndex);
  assert.equal(row.alignment.syncReview.eventId, 'synthetic-event-5');
  assert.deepEqual(row.alignment.views.left, { frameIndex: 35, timeMs: 1183, roundId: 'local-left',
    syncEvidence: '同一事件的合成視角 left', videoSha256: row.source.sha256,
    snapshotSha256: input.manifest.matches[0].views.left.snapshotSha256,
    matchingPublicEvidence: { riverRows: 4, meldCounts: 3 } });
  assert.equal(row.alignment.views.top.matchingPublicEvidence.riverRows, 3);
  assert(!Object.hasOwn(row, 'labels'));
  const draft = draftCalibrationReview(encode(bundle));
  assert.equal(draft.reviews.length, 2);
  assert.equal(draft.reviews[0].labels.nextSeatCalls, null);
  assert(Object.values(draft.reviews[0].labels.opponents).every(label => label.waits === null && label.legalWins === null));
});

test('refuses missing, adjusted, incomplete, or contradictory decision evidence', async () => {
  async function rejects(change, message) {
    const input = fixture();
    change(input);
    await assert.rejects(input.prepare(), message);
  }
  await rejects(({ manifest }) => { delete manifest.matches[0].views.top; }, /四個錄影視角/u);
  await rejects(({ manifest }) => { delete manifest.decisions[0].candidateReview; }, /合法候選及審閱依據/u);
  await rejects(({ manifest }) => { manifest.decisions[0].candidates = ['9m']; }, /出牌者同幀手牌/u);
  await rejects(({ manifest }) => { delete manifest.decisions[0].anchors.right.syncEvidence; }, /逐視角審閱依據/u);
  await rejects(({ manifest }) => { manifest.decisions[0].anchors.right.timeMs += .001; }, /精確同局畫格及時間/u);
  await rejects(({ manifest }) => { manifest.decisions[0].anchors.right.frameIndex++; }, /精確同局畫格及時間/u);
  await rejects(({ changeView }) => changeView('bottom', (_, doc) => {
    const first = doc.snapshots[0];
    doc.snapshots.push({ ...first, sequence: 1, source: { ...first.source, frameIndex: null } }, { ...first, sequence: 2 });
    doc.rounds[0].lastSnapshot = 2;
  }), /快照檔含有重複的指定影格/u);
  await rejects(({ changeView }) => changeView('right', state => { state.seats[0].hand[0] = null; }), /本人手牌或牌組未完整/u);
  await rejects(({ changeView }) => changeView('right', state => { state.remainingTiles++; }), /餘牌數不一致/u);
  await rejects(({ changeView }) => changeView('right', state => { state.activeSeat = 'left'; }), /輪次或餘牌欠缺/u);
  await rejects(({ changeView }) => changeView('right', state => { state.seats[1].discards.reverse(); }), /牌河位置順序/u);
  await rejects(({ changeView }) => changeView('right', state => { state.seats[1].discards.push('N'); }), /牌河張數/u);
  await rejects(({ changeView }) => changeView('right', state => { state.seats[1].visibleMeldGroups = 1; }), /牌組數不一致/u);
  await rejects(({ changeView }) => {
    for (const owner of CALIBRATION_SEATS) changeView(owner, state => {
      const seat = state.seats[rotations[owner].indexOf('bottom')];
      seat.visibleMeldGroups = 1;
      seat.melds = [owner === 'right' ? ['7s', '8s', '9s'] : ['1p', '2p', '3p']];
      if (owner === 'bottom') {
        seat.hand.splice(-3);
        seat.concealedCount = seat.hand.length;
      }
    });
  }, /已知牌組牌面不一致/u);
  await rejects(({ changeView }) => changeView('right', state => { state.seats[0].hand.fill('E', 0, 3); }), /同幀四家合計/u);
});

test('binds both hashes and refuses one view copied under another seat or across data splits', async () => {
  const damagedSnapshot = fixture();
  damagedSnapshot.manifest.matches[0].views.top.snapshotSha256 = digest('different snapshot');
  await assert.rejects(damagedSnapshot.prepare(), /快照檔 SHA-256/u);
  const damagedVideo = fixture();
  damagedVideo.files.set(damagedVideo.manifest.matches[0].views.top.video, Buffer.from('modified recording'));
  await assert.rejects(damagedVideo.prepare(), /錄影位元組 SHA-256/u);
  const oneView = fixture();
  oneView.manifest.matches[0].views.left = oneView.manifest.matches[0].views.bottom;
  await assert.rejects(oneView.prepare(), /各視角須使用獨立/u);
  const splitReuse = fixture();
  splitReuse.manifest.matches[1].views.right = splitReuse.manifest.matches[0].views.right;
  await assert.rejects(splitReuse.prepare(), /不可用於訓練與保留驗收組/u);
});

test('allows a recording spanning separate same-split matches while preventing reuse of its frames or local round', async () => {
  const input = fixture();
  const first = input.manifest.matches[0];
  const sameEveningMatch = { ...first, matchId: 'other-game-in-train-video' };
  const extraDecision = structuredClone(input.manifest.decisions[0]);
  extraDecision.matchId = sameEveningMatch.matchId;
  for (const owner of CALIBRATION_SEATS) {
    const anchor = extraDecision.anchors[owner];
    anchor.frameIndex += 500;
    anchor.timeMs += 10000;
    anchor.roundId += '-second';
    input.changeView(owner, (state, doc) => {
      const source = { frameIndex: anchor.frameIndex, timeMs: anchor.timeMs };
      doc.snapshots.push({ sequence: 1, source, roundId: anchor.roundId, state });
      doc.rounds.push({ ...doc.rounds[0], id: anchor.roundId, firstSnapshot: 1, lastSnapshot: 1 });
    });
  }
  input.manifest.matches.push(sameEveningMatch);
  input.manifest.decisions.splice(1, 0, extraDecision);
  const loads = [];
  const prepared = await prepareFourViewCalibrationInput(encode(input.manifest), view => {
    loads.push(view.video);
    return input.load(view);
  });
  assert.equal(loads.length, 8);
  assert.equal(new Set(loads).size, 8);
  assert.equal(prepared.decisions.length, 3);
  assert.equal(prepared.decisions[1].matchId, sameEveningMatch.matchId);
  assert.equal(prepared.decisions[0].source.sha256, prepared.decisions[1].source.sha256);
  assert.notEqual(prepared.decisions[0].source.frameIndex, prepared.decisions[1].source.frameIndex);
  extraDecision.anchors.bottom = structuredClone(input.manifest.decisions[0].anchors.bottom);
  await assert.rejects(input.prepare(), /視角畫格不可重複/u);
  extraDecision.anchors.bottom.frameIndex += 500;
  extraDecision.anchors.bottom.timeMs += 10000;
  await assert.rejects(input.prepare(), /同一來源牌局不可歸入多個場次/u);
});

test('offline CLI aligns exact four-view files, reviews, and fits without promoting synthetic input', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'open-mahjong-four-views-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const { manifest, files } = fixture();
  await Promise.all([...files].map(([path, bytes]) => writeFile(join(directory, path), bytes)));
  const input = join(directory, 'manifest.json');
  const output = join(directory, 'dataset.json');
  await writeFile(input, encode(manifest));
  await run(process.execPath, [script, input, output]);
  const bytes = await readFile(output);
  const bundle = JSON.parse(bytes.toString('utf8'));
  assert.equal(bundle.dataKind, 'synthetic');
  assert.equal(bundle.decisions.length, 2);
  const sheet = draftCalibrationReview(bytes);
  assert.equal(sheet.reviews.length, 2);
  for (const row of sheet.reviews) {
    row.review = { reviewer: '測試人員', evidence: '核對四份合成視角的等待牌。', unknownReason: '此範例未提供場上合法操作標註。' };
    for (const [position, label] of Object.entries(row.labels.opponents)) label.waits = row.suggestedWaits[position];
  }
  const reviewed = join(directory, 'review-sheet.json');
  const model = join(directory, 'model.json');
  await writeFile(reviewed, encode(sheet));
  await run(process.execPath, [reviewScript, 'fit', output, reviewed, model]);
  const fitted = JSON.parse(await readFile(model, 'utf8'));
  assert.equal(fitted.splitSizes.train.decisions, 1);
  assert.equal(fitted.splitSizes.holdout.decisions, 1);
  assert.throws(() => compileRiskCalibration(fitted), /觀測模型/u);
  await assert.rejects(run(process.execPath, [script, input, output]), /EEXIST/u);
});
