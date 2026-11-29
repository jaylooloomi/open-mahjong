import { isCliEntry } from '../src/shared/cli-entry.mjs';
import { readFile } from 'node:fs/promises';
import { openRightSecondMeldSource, readRightSecondMeldFixture, readRightSecondMeldFrame } from './build-right-second-meld-profile.mjs';
import { snapshotAtAnchor } from '../src/phase1/read-snapshots.mjs';
import { observeRightSecondMeldFaces } from '../src/phase1/right-second-meld.mjs';
import { observeSidePanels } from '../src/phase1/side-observations.mjs';

function aggregateRightMeldCount(image) {
  const view = {
    pixel(x, y, test) {
      const i = (Math.round(y) * image.width + Math.round(x)) * 3;
      return test(image.data[i], image.data[i + 1], image.data[i + 2]);
    },
    bounds: (...coords) => coords,
  };
  return observeSidePanels(view, 'right').visibleMeldGroups;
}

function hasPlateBounds(observed) {
  if (observed?.groupIndex !== 1 || observed.sizeConfirmed !== false ||
    !Array.isArray(observed.faces) || observed.faces.length !== 3 ||
    !Array.isArray(observed.faceBounds) || observed.faceBounds.length !== 3) return false;
  return [0, 1, 2].every(slot => {
    const bounds = observed.faceBounds[slot];
    return Array.isArray(bounds) && bounds.length === 4 && bounds.every(Number.isSafeInteger) &&
      bounds[2] > 0 && bounds[3] > 0 && (!slot || bounds[1] < observed.faceBounds[slot - 1][1]);
  });
}

function sameValues(actual, expected) {
  return Array.isArray(actual) && actual.length === expected.length &&
    actual.every((value, index) => value === expected[index]);
}

function checkSnapshot(snapshots, source, observed, { negative = false, aggregateUnknown = false } = {}) {
  if (!snapshots) return null;
  const snapshot = snapshotAtAnchor(snapshots, source.frameIndex, source.timeMs);
  if (!snapshot) return { status: 'snapshot-locator-missing', passed: false };
  const right = Array.isArray(snapshot.state?.seats) ? snapshot.state.seats[3] : null;
  const groups = right?.visibleMeldFaces;
  const validSeat = right?.position === 'right' && (groups == null || Array.isArray(groups));
  const second = validSeat ? (groups ?? []).filter(group => group?.groupIndex === 1) : [];
  const group = second[0] ?? null;
  const aggregateMatch = !aggregateUnknown || right?.visibleMeldGroups === null;
  const boundsMatch = Boolean(observed && hasPlateBounds(group) &&
    group.faceBounds.every((bounds, slot) => sameValues(bounds, observed.faceBounds[slot])));
  const facesMatch = Boolean(observed && group && sameValues(group.faces, observed.faces));
  const passed = validSeat && (negative ? second.length === 0 :
    second.length === 1 && boundsMatch && facesMatch && aggregateMatch);
  return {
    status: passed ? 'matched' : 'state-mismatch',
    coverage: snapshot.source.frameIndex === source.frameIndex ? 'exact' : 'held-state',
    source: snapshot.source,
    observed: group,
    visibleMeldGroups: right?.visibleMeldGroups ?? null,
    boundsMatch: negative ? null : boundsMatch,
    facesMatch: negative ? null : facesMatch,
    aggregateMatch: aggregateUnknown ? aggregateMatch : null,
    passed,
  };
}

export async function verifyRightSecondMeld(video, document) {
  const fixture = await readRightSecondMeldFixture();
  if (document != null && (document.source?.kind !== 'video' || document.source.sha256 !== fixture.sourceSha256 ||
    !Array.isArray(document.snapshots))) throw new Error('Right second meld snapshots do not match the video source.');
  const snapshots = document?.snapshots;
  const seekIndex = await openRightSecondMeldSource(video, fixture);
  async function observe(reference) {
    const image = await readRightSecondMeldFrame(video, seekIndex, reference);
    return { image, observed: observeRightSecondMeldFaces(image), source: {
      timeMs: image.timeMs, frameIndex: image.frameIndex,
    } };
  }

  const holdout = [];
  for (const expected of fixture.holdout) {
    const { observed, source } = await observe(expected);
    const labeled = observed?.faces?.filter(label => label !== null).length ?? 0;
    const correct = observed?.faces?.filter((label, slot) => label === expected.faces[slot]).length ?? 0;
    const snapshot = checkSnapshot(snapshots, source, observed);
    holdout.push({ expected, source, observed, correct, wrong: labeled - correct, plates: hasPlateBounds(observed), snapshot });
  }

  const negativeControls = [];
  for (const expected of fixture.negativeControls) {
    const { observed, source } = await observe(expected);
    const snapshot = checkSnapshot(snapshots, source, observed, { negative: true });
    negativeControls.push({ expected, source, observed, passed: observed === null, snapshot });
  }

  const geometryWithoutAggregateCount = [];
  for (const expected of fixture.geometryWithoutAggregateCount) {
    const { image, observed, source } = await observe(expected);
    const visibleMeldGroups = aggregateRightMeldCount(image);
    const snapshot = checkSnapshot(snapshots, source, observed, { aggregateUnknown: true });
    geometryWithoutAggregateCount.push({ expected, source, observed, visibleMeldGroups,
      passed: visibleMeldGroups === null && hasPlateBounds(observed), snapshot });
  }

  const correct = holdout.reduce((sum, row) => sum + row.correct, 0);
  const wrong = holdout.reduce((sum, row) => sum + row.wrong, 0);
  const sourcePassed = holdout.every(row => row.plates) && wrong === 0 && correct >= fixture.minimumHoldoutLabels &&
    negativeControls.every(row => row.passed) && geometryWithoutAggregateCount.every(row => row.passed);
  const checkedRows = [...holdout, ...negativeControls, ...geometryWithoutAggregateCount];
  const snapshotsPassed = snapshots ? checkedRows.every(row => row.snapshot.passed) : null;
  const missingSnapshotLocators = checkedRows.filter(row => row.snapshot?.status === 'snapshot-locator-missing')
    .map(row => row.source);
  return { sourceSha256: fixture.sourceSha256, distinctEventLabeledSlots: holdout.length * 3, correct, wrong,
    holdout, negativeControls, geometryWithoutAggregateCount, sourcePassed, snapshotsPassed, missingSnapshotLocators,
    passed: sourcePassed && snapshotsPassed !== false };
}

export async function runCli() {
  try {
    const [, , video, documentPath] = process.argv;
    if (!video) throw new Error('Usage: node verify-right-second-meld.mjs <annotated recording> [video snapshots JSON]');
    const document = documentPath ? JSON.parse(await readFile(documentPath, 'utf8')) : null;
    const report = await verifyRightSecondMeld(video, document);
    console.log(JSON.stringify(report, null, 2));
    if (!report.passed) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

if (isCliEntry(import.meta.url)) await runCli();
