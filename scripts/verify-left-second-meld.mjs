import { isCliEntry } from '../src/shared/cli-entry.mjs';
import { readFile } from 'node:fs/promises';
import { openLeftSecondMeldSource, readLeftSecondMeldFixture, readLeftSecondMeldFrame } from './build-left-second-meld-profile.mjs';
import { makeLeftSecondMeldProfile, observeLeftSecondMeldFaces } from '../src/phase1/left-second-meld.mjs';
import { snapshotAtAnchor } from '../src/phase1/read-snapshots.mjs';

function sameValues(actual, expected) {
  return Array.isArray(actual) && actual.length === expected.length &&
    actual.every((value, index) => value === expected[index]);
}

function hasPlateBounds(observed) {
  if (observed?.groupIndex !== 1 || observed.sizeConfirmed !== false ||
    !Array.isArray(observed.faces) || observed.faces.length !== 3 ||
    !Array.isArray(observed.faceBounds) || observed.faceBounds.length !== 3) return false;
  return [0, 1, 2].every(slot => {
    const bounds = observed.faceBounds[slot];
    return Array.isArray(bounds) && bounds.length === 4 && bounds.every(Number.isSafeInteger) &&
      bounds[2] > 0 && bounds[3] > 0 && (!slot || bounds[1] > observed.faceBounds[slot - 1][1]);
  });
}

function checkSnapshot(snapshots, source, expected, observed) {
  if (!snapshots) return null;
  const snapshot = snapshotAtAnchor(snapshots, source.frameIndex, source.timeMs);
  if (!snapshot) return { status: 'snapshot-locator-missing', passed: false };
  const left = Array.isArray(snapshot.state?.seats) ? snapshot.state.seats[1] : null;
  const groups = left?.visibleMeldFaces;
  const validSeat = left?.position === 'left' && (groups == null || Array.isArray(groups));
  const second = validSeat ? (groups ?? []).filter(group => group?.groupIndex === 1) : [];
  const group = second[0] ?? null;
  const positive = Array.isArray(expected.faces);
  const boundsMatch = Boolean(observed && hasPlateBounds(group) &&
    group.faceBounds.every((bounds, slot) => sameValues(bounds, observed.faceBounds[slot])));
  const facesMatch = Boolean(observed && group && sameValues(group.faces, observed.faces));
  const occludedSlots = expected.occludedSlots ?? [];
  const occludedPreserved = occludedSlots.every(slot => group?.faces?.[slot] === null);
  const passed = validSeat && (positive
    ? second.length === 1 && boundsMatch && facesMatch && occludedPreserved
    : second.length === 0);
  return {
    status: passed ? 'matched' : 'state-mismatch',
    coverage: snapshot.source.frameIndex === source.frameIndex ? 'exact' : 'held-state',
    source: snapshot.source,
    observed: group,
    boundsMatch: positive ? boundsMatch : null,
    facesMatch: positive ? facesMatch : null,
    occludedPreserved: occludedSlots.length > 0 ? occludedPreserved : null,
    passed,
  };
}

export async function verifyLeftSecondMeld(video, document) {
  const fixture = await readLeftSecondMeldFixture();
  if (document != null && (document.source?.kind !== 'video' || document.source.sha256 !== fixture.sourceSha256 ||
    !Array.isArray(document.snapshots))) throw new Error('Left second meld snapshots do not match the video source.');
  const snapshots = document?.snapshots;
  const seekIndex = await openLeftSecondMeldSource(video, fixture);

  async function check(references) {
    const rows = [];
    for (const expected of references) {
      const image = await readLeftSecondMeldFrame(video, seekIndex, expected);
      const source = { timeMs: image.timeMs, frameIndex: image.frameIndex };
      const observed = observeLeftSecondMeldFaces(image);
      const snapshot = checkSnapshot(snapshots, source, expected, observed);
      if (!expected.faces) {
        rows.push({ expected, source, observed, passed: observed === null, snapshot });
        continue;
      }
      const profile = makeLeftSecondMeldProfile(image);
      const occludedSlots = profile?.flatMap((mask, slot) => mask === null ? [slot] : []) ?? [];
      const labeled = observed?.faces.filter(label => label !== null).length ?? 0;
      const correct = observed?.faces.filter((label, slot) => label !== null && label === expected.faces[slot]).length ?? 0;
      const plates = hasPlateBounds(observed);
      const wrong = labeled - correct;
      const occlusionMatches = sameValues(occludedSlots, expected.occludedSlots ?? []) &&
        occludedSlots.every(slot => observed?.faces[slot] === null);
      rows.push({ expected, source, observed, correct, wrong, plates, occludedSlots, occlusionMatches,
        passed: plates && occlusionMatches && wrong === 0, snapshot });
    }
    return rows;
  }

  const holdout = await check(fixture.holdout);
  const sameEventControls = await check(fixture.sameEventControls);
  const negativeControls = await check(fixture.negativeControls);
  const distinctEventLabeledSlots = holdout.reduce((sum, row) => sum + row.expected.faces.filter(Boolean).length, 0);
  const correct = holdout.reduce((sum, row) => sum + row.correct, 0);
  const wrong = holdout.reduce((sum, row) => sum + row.wrong, 0);
  const checkedRows = [...holdout, ...sameEventControls, ...negativeControls];
  const sourcePassed = correct >= fixture.minimumHoldoutLabels && checkedRows.every(row => row.passed) &&
    sameEventControls.every(row => row.correct === row.expected.faces.length);
  const snapshotsPassed = snapshots ? checkedRows.every(row => row.snapshot.passed) : null;
  const missingSnapshotLocators = checkedRows.filter(row => row.snapshot?.status === 'snapshot-locator-missing')
    .map(row => row.source);

  return { sourceSha256: fixture.sourceSha256, distinctEventLabeledSlots, correct, wrong,
    holdout, sameEventControls, negativeControls, sourcePassed, snapshotsPassed, missingSnapshotLocators,
    passed: sourcePassed && snapshotsPassed !== false };
}

export async function runCli() {
  try {
    const [, , video, documentPath] = process.argv;
    if (!video) throw new Error('Usage: node verify-left-second-meld.mjs <annotated recording> [video snapshots JSON]');
    const document = documentPath ? JSON.parse(await readFile(documentPath, 'utf8')) : null;
    const report = await verifyLeftSecondMeld(video, document);
    console.log(JSON.stringify(report, null, 2));
    if (!report.passed) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

if (isCliEntry(import.meta.url)) await runCli();
