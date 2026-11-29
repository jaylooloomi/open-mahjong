import { isCliEntry } from '../src/shared/cli-entry.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { buildVideoSeekIndex, decodeVideo } from '../src/shared/media.mjs';
import { snapshotAtAnchor } from '../src/phase1/read-snapshots.mjs';
import { observeSettlementDisplay, SETTLEMENT_PROFILE_SOURCE_SHA256, SETTLEMENT_PROFILE_VERSION } from '../src/phase1/settlement-display.mjs';

const sourceSha256 = SETTLEMENT_PROFILE_SOURCE_SHA256;
const fields = ['handWinnings', 'totalReceived', 'totalTai'];
const fieldLabels = ['當手贏得', '共得神幣', '總台數'];

// These distinct rounds were not used to build the digit or label masks.
const holdout = [
  [11, 76421, 1279847.934216476, ['3,315', '3,315', '6']],
  [13, 96927, 1623268.7444524458, ['765', '765', '2']],
  [14, 103556, 1734286.814824739, ['1,105', '1,105', '4']],
  [18, 140387, 2351107.8360771043, ['935', '935', '3']],
  [22, 179061, 2998785.8016110933, ['595', '595', '1']],
  [23, 189367, 3171383.8153774007, ['595', '595', '1']],
  [24, 200806, 3362956.557418231, ['1,955', '1,955', '2']],
  [26, 215597, 3610666.3596322285, ['1,955', '1,955', '2']],
  [28, 229341, 3840841.7042086045, ['765', '765', '2']],
  [29, 238533, 3994783.189027147, ['6,375', '6,375', '12']],
  [30, 245222, 4106806.099378674, ['935', '935', '3']],
  [31, 254834, 4267781.464051849, ['935', '935', '3']],
];
const negative = [
  ['self-draw animation', 6031, 101003.16524593458],
  ['red transition away from the score panel', 6287, 105290.48249066336],
  ['red transition with no labels', 11823, 198003.71790792316],
  ['open table after the result', 44472, 744787.3926077272],
  ['draw animation', 68758, 1151513.1215353955],
  ['open table after a draw', 68907, 1154008.4741504914],
  ['partially covered translucent panel', 83240, 1394047.9978563413],
  ['open table after the result', 207321, 3472065.431829981],
  ['open table after the result', 223659, 3745683.35817521],
  ['red transition with no labels', 255266, 4275016.311902329],
  ['ordinary table', 2986, 50007.53629984424],
  ['menu', 120, 2009.6799584666142],
];

async function sha256(path) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  return hash.digest('hex');
}

async function readFrame(path, seekIndex, frameIndex, timeMs) {
  for await (const frame of decodeVideo(path, { seekIndex, startMs: timeMs - 0.01, endMs: timeMs + 0.01 })) {
    if (frame.frameIndex === frameIndex && Math.abs(frame.timeMs - timeMs) < 0.01) return frame;
  }
  throw new Error('The fixture source locator could not be verified: ' + frameIndex);
}

function inFrame(bounds, { width, height }) {
  if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isSafeInteger)) return false;
  const [left, top, w, h] = bounds;
  return left >= 0 && top >= 0 && w > 0 && h > 0 && left + w <= width && top + h <= height;
}

function checkPanel(observed, frame, expected, counts) {
  const panel = observed?.kind === SETTLEMENT_PROFILE_VERSION && inFrame(observed.bounds, frame) &&
    fields.every((key, i) => {
      const field = observed.fields[key];
      return field?.label === fieldLabels[i] && inFrame(field.bounds, frame) && inFrame(field.labelBounds, frame);
    });
  if (panel) counts.panels++;
  const values = fields.map((key, i) => {
    const field = observed?.fields[key];
    const value = field?.text ?? null;
    const status = value === null && (field == null || field.value === null) ? 'abstained'
      : value === expected[i] && field.value === Number(expected[i].replaceAll(',', '')) ? 'correct' : 'wrong';
    counts[status]++;
    return { field: key, expected: expected[i], observed: value, status };
  });
  return { panel, values };
}

const newCounts = () => ({ panels: 0, correct: 0, abstained: 0, wrong: 0, negativeClaims: 0 });
const acceptable = counts => counts.panels === holdout.length && counts.correct >= 30 && counts.wrong === 0 && counts.negativeClaims === 0;

export async function verifySettlementDisplays(video, document) {
  assert.equal(await sha256(video), sourceSha256, 'Settlement holdout does not belong to this recording.');
  if (document) assert.equal(document.source.sha256, sourceSha256, 'Settlement holdout does not belong to these snapshots.');
  const seekIndex = await buildVideoSeekIndex(video);
  const positives = [];
  const negatives = [];
  const counts = newCounts();
  const exported = document ? { counts: newCounts(), missingLocators: 0 } : null;
  for (const [round, frameIndex, timeMs, expected] of holdout) {
    const frame = await readFrame(video, seekIndex, frameIndex, timeMs);
    const source = { timeMs, frameIndex };
    const direct = checkPanel(observeSettlementDisplay(frame), frame, expected, counts);
    const row = { round, source, ...direct };
    if (exported) {
      const snapshot = snapshotAtAnchor(document.snapshots, frameIndex, timeMs);
      if (!snapshot) exported.missingLocators++;
      row.exported = { heldFrom: snapshot?.source ?? null,
        ...checkPanel(snapshot?.state.settlement?.display, frame, expected, exported.counts) };
    }
    positives.push(row);
  }
  for (const [view, frameIndex, timeMs] of negative) {
    const frame = await readFrame(video, seekIndex, frameIndex, timeMs);
    const rejected = observeSettlementDisplay(frame) === null;
    if (!rejected) counts.negativeClaims++;
    const row = { view, source: { timeMs, frameIndex }, rejected };
    if (exported) {
      const snapshot = snapshotAtAnchor(document.snapshots, frameIndex, timeMs);
      if (!snapshot) exported.missingLocators++;
      row.exported = { heldFrom: snapshot?.source ?? null, rejected: snapshot?.state.settlement?.display == null };
      if (!row.exported.rejected) exported.counts.negativeClaims++;
    }
    negatives.push(row);
  }
  if (exported) exported.passed = exported.missingLocators === 0 && acceptable(exported.counts);
  return {
    scope: 'Distinct same-recording settlement frames excluded from glyph development. Displayed values only.',
    sourceSha256, positives, negatives, counts, exported,
    passed: acceptable(counts) && (exported?.passed ?? true),
  };
}

export async function runCli() {
  const video = process.argv[2];
  if (!video) {
    console.error('Usage: node verify-settlement-display.mjs <local-source-video>');
    process.exitCode = 1;
  } else {
    verifySettlementDisplays(video).then(report => {
      console.log(JSON.stringify(report, null, 2));
      if (!report.passed) process.exitCode = 1;
    }).catch(error => {
      console.error(error.message);
      process.exitCode = 1;
    });
  }
}

if (isCliEntry(import.meta.url)) await runCli();
