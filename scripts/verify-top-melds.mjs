import { isCliEntry } from '../src/shared/cli-entry.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { buildVideoSeekIndex, readImage } from '../src/shared/media.mjs';
import { snapshotAtAnchor } from '../src/phase1/read-snapshots.mjs';
import { buildTopMeldProfile, readTopMeldFixture, readTopMeldSample, sourceSha256, topMeldView } from './build-top-meld-profile.mjs';
import { readTopMeldFaces } from '../src/phase1/top-meld-faces.mjs';
import { readTopObservations } from '../src/phase1/top-observations.mjs';

function emptyCounts() {
  return { labeled: 0, correct: 0, abstained: 0, mislabeled: 0, negative: 0, unsupportedClaims: 0 };
}

function countFaces(counters, expected, observed) {
  for (let index = 0; index < expected.length; index++) {
    if (expected[index] === null) {
      counters.negative++;
      if (observed[index] !== null) counters.unsupportedClaims++;
    } else {
      counters.labeled++;
      if (observed[index] === expected[index]) counters.correct++;
      else if (observed[index] === null) counters.abstained++;
      else counters.mislabeled++;
    }
  }
}

function topGroup(snapshot, groupIndex) {
  return snapshot?.state?.seats?.find(seat => seat.position === 'top')?.visibleMeldFaces
    ?.find(group => group.groupIndex === groupIndex);
}

function visibleFaces(group) {
  return [0, 1, 2].map(index => group?.faces?.[index] ?? null);
}

function observedScaledGroup(view, groupIndex, profile) {
  const { visibleMeldGroupIndices } = readTopObservations(view);
  const group = readTopMeldFaces(view, visibleMeldGroupIndices, profile)
    .find(item => item.groupIndex === groupIndex);
  return visibleFaces(group);
}

function simulateResizedCapture(view, width) {
  const scale = width / 1150;
  return {
    pixel(x, y, fn) {
      // Sample the normalized source through a resized raster so pixel rounding
      // and interpolated colors are independent of the native match masks.
      const refX = (Math.round(x * scale) + 0.5) / scale - 0.5;
      const refY = (Math.round(y * scale) + 0.5) / scale - 0.5;
      const dx = refX - Math.floor(refX);
      const dy = refY - Math.floor(refY);
      const sums = [0, 0, 0];
      for (const [shiftX, weightX] of [[0, 1 - dx], [1, dx]]) {
        for (const [shiftY, weightY] of [[0, 1 - dy], [1, dy]]) {
          const x0 = Math.floor(refX) + shiftX;
          const y0 = Math.floor(refY) + shiftY;
          const weight = weightX * weightY;
          view.pixel(x0, y0, (r, g, b) => {
            sums[0] += r * weight;
            sums[1] += g * weight;
            sums[2] += b * weight;
          });
        }
      }
      return fn(...sums.map(Math.round));
    },
    bounds(x, y, w, h) {
      return [x, y, w, h].map(value => Math.round(value * scale));
    },
  };
}

// Assess the independently authored anchors on the actual emitted documents,
// including frames where an unchanged state is represented by an earlier snapshot.
export async function verifyTopMeldHandoff(videoDocument, imageDocument) {
  const fixture = await readTopMeldFixture();
  if (videoDocument?.source?.kind !== 'video' || videoDocument.source.sha256 !== fixture.sourceSha256 ||
      !Array.isArray(videoDocument.snapshots) || !videoDocument.snapshots.length) {
    throw new Error('These video snapshots do not match the top meld handoff source.');
  }
  if (imageDocument != null && (imageDocument.source?.kind !== 'image' ||
      imageDocument.source.sha256 !== fixture.screenshot.sha256 || imageDocument.snapshots?.length !== 1)) {
    throw new Error('These image snapshots do not match the top meld handoff image.');
  }
  const counts = emptyCounts();
  let matchingAnchors = 0;
  let missingLocators = 0;
  let invalidSizeClaims = 0;
  const rows = [];
  for (const [frameIndex, timeMs, groupIndex, expected] of fixture.handoff.anchors) {
    const snapshot = snapshotAtAnchor(videoDocument.snapshots, frameIndex, timeMs);
    const group = topGroup(snapshot, groupIndex);
    const observed = visibleFaces(group);
    if (!snapshot) missingLocators++;
    if (group && group.sizeConfirmed !== false) invalidSizeClaims++;
    if (expected.some(face => face !== null) && expected.every((face, index) => observed[index] === face)) matchingAnchors++;
    countFaces(counts, expected, observed);
    rows.push({ requested: { frameIndex, timeMs }, heldFrom: snapshot?.source ?? null, groupIndex, expected, observed });
  }
  let displayQuality = null;
  if (imageDocument) {
    const imageGroup = topGroup(imageDocument.snapshots[0], fixture.screenshot.groupIndex);
    if (imageGroup && imageGroup.sizeConfirmed !== false) invalidSizeClaims++;
    displayQuality = {
      counts: emptyCounts(),
      expected: fixture.screenshot.faces,
      observed: visibleFaces(imageGroup),
    };
    countFaces(displayQuality.counts, displayQuality.expected, displayQuality.observed);
  }
  return {
    passed: matchingAnchors >= fixture.handoff.minimumMatchingAnchors && missingLocators === 0 &&
      invalidSizeClaims === 0 && counts.mislabeled === 0 && counts.unsupportedClaims === 0 &&
      (!displayQuality || (displayQuality.counts.correct === fixture.screenshot.faces.length &&
        displayQuality.counts.mislabeled === 0)),
    matchingAnchors, minimumMatchingAnchors: fixture.handoff.minimumMatchingAnchors,
    missingLocators, invalidSizeClaims, counts, rows, displayQuality,
  };
}

export async function verifyTopMelds(source, { profile, screenshot } = {}) {
  const fixture = await readTopMeldFixture();
  if (await sourceSha256(source) !== fixture.sourceSha256) throw new Error('The top meld holdout recording hash does not match.');
  profile ??= await buildTopMeldProfile(source, fixture);
  const seekIndex = await buildVideoSeekIndex(source);
  const rows = [];
  const counts = emptyCounts();
  const byKind = new Map();
  const scaled = fixture.scaledRegistration;
  const scaledCounts = emptyCounts();
  const scaledRows = [];
  const testedResizes = new Set();
  let previousSeconds;
  let sample;
  for (const [seconds, groupIndex, expected, kind] of fixture.holdout) {
    if (previousSeconds !== seconds) {
      sample = await readTopMeldSample(source, seekIndex, seconds);
      previousSeconds = seconds;
    }
    const [observation] = readTopMeldFaces(sample.view, [groupIndex], profile);
    if (observation.sizeConfirmed !== false) throw new Error('Top faces must not establish the full group size.');
    const observed = observation.faces;
    if (!byKind.has(kind)) byKind.set(kind, emptyCounts());
    countFaces(byKind.get(kind), expected, observed);
    countFaces(counts, expected, observed);
    rows.push({ timeMs: sample.timeMs, frameIndex: sample.frameIndex, groupIndex, kind, expected, observed });
    if (testedResizes.has(seconds)) continue;
    testedResizes.add(seconds);
    for (const [, group, truth] of scaled.samples.filter(([sampleTime]) => sampleTime === seconds)) {
      const onlyFourCircle = faces => faces.map(face => face === '4p' ? face : null);
      for (const width of scaled.sourceWidths) {
        const view = simulateResizedCapture(sample.view, width);
        const detected = observedScaledGroup(view, group, profile);
        countFaces(scaledCounts, onlyFourCircle(truth), onlyFourCircle(detected));
        scaledRows.push({ timeMs: sample.timeMs, frameIndex: sample.frameIndex, width, groupIndex: group, expected: truth, observed: detected });
      }
    }
  }
  let image = null;
  if (screenshot) {
    const sha256 = await sourceSha256(screenshot);
    if (sha256 !== fixture.screenshot.sha256) throw new Error('The top meld screenshot hash does not match.');
    const { groupIndex, faces, offsetY } = fixture.screenshot;
    const view = topMeldView(await readImage(screenshot), offsetY);
    const observed = observedScaledGroup(view, groupIndex, profile);
    const counts = emptyCounts();
    countFaces(counts, faces, observed);
    image = { sha256, groupIndex, expected: faces, observed, counts,
      passed: counts.correct === faces.length && counts.mislabeled === 0 };
  }
  const scaledRegistration = {
    passed: scaledRows.length === scaled.samples.length * scaled.sourceWidths.length &&
      scaledCounts.correct >= scaled.minimumCorrect && scaledCounts.unsupportedClaims === 0,
    counts: scaledCounts,
    rows: scaledRows,
  };
  return {
    passed: counts.correct >= fixture.minimumCorrect && counts.mislabeled === 0 &&
      counts.unsupportedClaims === 0 && scaledRegistration.passed && (image?.passed ?? true),
    sourceSha256: fixture.sourceSha256,
    calibrationFaces: profile.rows.length,
    trainingLabels: [...new Set(profile.rows.map(({ label }) => label))].sort(),
    counts,
    byKind: Object.fromEntries(byKind),
    rows,
    screenshot: image,
    scaledRegistration,
    scope: 'Visible faces only. Holdout timestamps are disjoint from calibration; stability rows may show the same underlying group later in a recording.',
  };
}

async function main() {
  const [, , source, output, screenshot] = process.argv;
  if (!source || !output) throw new Error('Usage: node verify-top-melds.mjs <video> <report.json> [screenshot]');
  const report = await verifyTopMelds(source, { screenshot });
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ passed: report.passed, ...report.counts, screenshot: report.screenshot?.passed ?? null }));
  if (!report.passed) process.exitCode = 1;
}

export async function runCli() {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

if (isCliEntry(import.meta.url)) await runCli();
