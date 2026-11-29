import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { buildVideoSeekIndex, decodeVideo } from '../shared/media.mjs';
import { BOTTOM_MELD_STARTS, observeRaisedBottomMeld } from './raised-bottom-meld.mjs';
import { snapshotAtAnchor } from './read-snapshots.mjs';

function normalizedFrame(image) {
  if (image.width !== 1150 || image.height !== 720 || image.data?.length !== image.width * image.height * 3) return null;
  return {
    pixel(x, y, test) {
      const i = (Math.round(y) * image.width + Math.round(x)) * 3;
      return test(image.data[i], image.data[i + 1], image.data[i + 2]);
    },
    bounds(x, y, width, height) { return [x, y, width, height]; },
  };
}

function geometryMatches(expected, found) {
  if (expected.groupStart == null) return found.length === 0;
  return found.length === 1 && found[0].groupStart === expected.groupStart && found[0].coveredCenterSlot === 1;
}

function sameBounds(actual, observed) {
  return Array.isArray(actual) && Array.isArray(observed) && actual.length === observed.length &&
    actual.every((value, i) => value === observed[i]);
}

function checkMelds(expected, state, observed) {
  const bottom = state?.seats?.find(seat => seat.position === 'bottom');
  if (!bottom) return { meld: null, evidence: null, passed: false };
  const melds = bottom.melds ?? [];
  const raised = bottom.raisedMeldTiles ?? [];
  if (expected.groupStart == null) {
    return { meld: null, evidence: null, passed: raised.length === 0 && melds.every(meld => meld?.length !== 4) };
  }
  const index = BOTTOM_MELD_STARTS.indexOf(expected.groupStart);
  const meld = melds[index] ?? null;
  const evidence = raised.find(tile => tile.groupIndex === index) ?? null;
  const geometry = observed.find(tile => tile.groupStart === expected.groupStart);
  const covered = state.issues?.some(issue => issue.path === `/seats/0/melds/${index}/1` && issue.reason === 'occluded') ?? false;
  return { meld, evidence, covered, passed: raised.length === 1 && meld?.length === 4 && meld[1] === null &&
    meld[3] === expected.raisedTile && covered && sameBounds(evidence?.raisedBounds, geometry?.raisedBounds) &&
    sameBounds(evidence?.lowerFootBounds, geometry?.lowerFootBounds) };
}

function checkSnapshot(snapshots, expected, source, observed) {
  if (!source) return { status: 'native-locator-missing', passed: false };
  const snapshot = snapshotAtAnchor(snapshots, source.frameIndex, source.timeMs);
  if (!snapshot) return { status: 'snapshot-locator-missing', passed: false };
  const verdict = checkMelds(expected, snapshot.state, observed);
  return {
    ...verdict,
    status: verdict.passed ? 'matched' : 'state-mismatch',
    source: snapshot.source,
    coverage: snapshot.source.frameIndex === source.frameIndex ? 'exact' : 'held-state',
  };
}

export async function verifyBottomKongs(video, recognizeFrame, document) {
  const fixture = JSON.parse(await readFile(new URL('../../fixtures/bottom-kongs.json', import.meta.url), 'utf8'));
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(video)) hash.update(chunk);
  const sourceSha256 = hash.digest('hex');
  if (sourceSha256 !== fixture.sourceSha256) throw new Error('Bottom meld reference frames do not match the source.');
  if (document != null && (document.source?.kind !== 'video' || document.source.sha256 !== sourceSha256 ||
    !Array.isArray(document.snapshots))) throw new Error('Bottom meld snapshots do not match the video source.');
  const snapshots = document?.snapshots;

  const seekIndex = await buildVideoSeekIndex(video);
  async function check(references) {
    const rows = [];
    for (const expected of references) {
      let row = { expected, source: null, observed: [], vision: null,
        snapshot: snapshots ? checkSnapshot(snapshots, expected, null, []) : null, passed: false };
      for await (const image of decodeVideo(video, { seekIndex, startMs: expected.timeMs, maxFrames: 1 })) {
        const source = { timeMs: image.timeMs, frameIndex: image.frameIndex };
        const frame = normalizedFrame(image);
        const observed = frame ? BOTTOM_MELD_STARTS.map(start => observeRaisedBottomMeld(frame, start)).filter(Boolean) : [];
        const vision = recognizeFrame ? checkMelds(expected, (await recognizeFrame({ ...image, source })).state, observed) : null;
        const aligned = frame !== null && source.frameIndex === expected.frameIndex;
        const snapshot = snapshots ? checkSnapshot(snapshots, expected, aligned ? source : null, observed) : null;
        row = { expected, source, observed, vision, snapshot,
          passed: aligned && geometryMatches(expected, observed) && vision?.passed !== false && snapshot?.passed !== false };
      }
      rows.push(row);
    }
    return { rows, passed: rows.every(row => row.passed) };
  }

  const development = await check(fixture.development);
  const holdout = await check(fixture.holdout);
  const negativeControls = await check(fixture.negativeControls);
  const missingLocators = [development, holdout, negativeControls].flatMap(group => group.rows
    .filter(row => row.snapshot?.status.endsWith('-locator-missing'))
    .map(({ expected, source, snapshot }) => ({ expectedTimeMs: expected.timeMs, expectedFrameIndex: expected.frameIndex,
      source, reason: snapshot.status })));
  return { sourceSha256, development, holdout, negativeControls, productionVisionChecked: Boolean(recognizeFrame),
    emittedSnapshotsChecked: snapshots != null, missingLocators,
    passed: development.passed && holdout.passed && negativeControls.passed };
}
