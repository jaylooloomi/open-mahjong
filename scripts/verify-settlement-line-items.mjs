import { isCliEntry } from '../src/shared/cli-entry.mjs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { buildSettlementLineItemProfile, locateSettlementLineItemSource, readSettlementLineItemFixture, readSettlementLineItemFrame } from './build-settlement-line-item-profile.mjs';
import { readSettlementLineItems } from '../src/phase1/settlement-line-items.mjs';
import { snapshotAtAnchor } from '../src/phase1/read-snapshots.mjs';

function fieldCounts() {
  return { labeled: 0, correct: 0, abstained: 0, wrong: 0 };
}

function counts() {
  return { label: fieldCounts(), tai: fieldCounts(), blankOrOffPanel: 0, unsupportedRows: 0, invalidRows: 0 };
}

function validRect(box) {
  return Array.isArray(box) && box.length === 4 && box.every(Number.isSafeInteger) &&
    box[0] >= 0 && box[1] >= 0 && box[2] > 0 && box[3] > 0;
}

function indexRows(values, counter) {
  const slots = new Map();
  if (values == null) return slots;
  if (!Array.isArray(values)) {
    counter.invalidRows++;
    return slots;
  }
  for (const row of values) {
    if (!Number.isSafeInteger(row?.slot) || row.slot < 0 || row.slot >= 4 || slots.has(row.slot)) {
      counter.invalidRows++;
      continue;
    }
    slots.set(row.slot, row);
  }
  return slots;
}

function recordField(counter, expected, observed, bounds) {
  counter.labeled++;
  if (observed == null) counter.abstained++;
  else if (observed === expected && validRect(bounds)) counter.correct++;
  else counter.wrong++;
}

function recordSlot(counter, expected, row) {
  if (!expected) {
    counter.blankOrOffPanel++;
    if (row) counter.unsupportedRows++;
    return;
  }
  recordField(counter.label, expected[0], row?.label, row?.labelBounds);
  recordField(counter.tai, expected[1], row?.tai, row?.taiBounds);
}

function passes(counter, fixture) {
  return counter.label.correct >= fixture.minimumCorrectLabels && counter.tai.correct >= fixture.minimumCorrectTai &&
    counter.label.wrong === 0 && counter.tai.wrong === 0 && counter.unsupportedRows === 0 && counter.invalidRows === 0;
}

export async function verifySettlementLineItems(source, { profile, document } = {}) {
  const fixture = await readSettlementLineItemFixture();
  if (document != null && (document.source?.kind !== 'video' || document.source.sha256 !== fixture.sourceSha256 ||
      !Array.isArray(document.snapshots) || document.snapshots.length === 0)) {
    throw new Error('These emitted snapshots do not match the settlement line-item source.');
  }
  const seekIndex = await locateSettlementLineItemSource(source);
  profile ??= await buildSettlementLineItemProfile(source, { fixture, seekIndex });
  const rawCounts = counts();
  const rows = [];
  const emitted = document == null ? null : { counts: counts(), missingLocators: 0, rows: [] };
  for (const [seconds, expected] of fixture.holdout) {
    const frame = await readSettlementLineItemFrame(source, seekIndex, seconds);
    const anchor = { timeMs: frame.timeMs, frameIndex: frame.frameIndex };
    const observed = indexRows(readSettlementLineItems(frame, profile), rawCounts);
    const snapshot = emitted ? snapshotAtAnchor(document.snapshots, frame.frameIndex, frame.timeMs) : null;
    if (emitted && !snapshot) emitted.missingLocators++;
    const saved = snapshot ? indexRows(snapshot.state?.settlement?.visibleLineItems, emitted.counts) : null;
    for (let slot = 0; slot < 4; slot++) {
      const truth = expected[slot] ?? null;
      const evidence = observed.get(slot) ?? null;
      const pilotUnknown = fixture.pilotAbstentions.find(([time, position]) => time === seconds && position === slot)?.[2] ?? [];
      const viewportMayClipRows = fixture.viewportMayClipRows.includes(seconds);
      recordSlot(rawCounts, truth, evidence);
      rows.push({ ...anchor, slot, expected: truth, observed: evidence, pilotUnknown, viewportMayClipRows });
      if (emitted) {
        const savedEvidence = saved?.get(slot) ?? null;
        if (snapshot) recordSlot(emitted.counts, truth, savedEvidence);
        emitted.rows.push({ ...anchor, heldFrom: snapshot?.source ?? null, slot, expected: truth, observed: savedEvidence, viewportMayClipRows });
      }
    }
  }
  const rawPassed = passes(rawCounts, fixture);
  if (emitted) emitted.passed = emitted.missingLocators === 0 && passes(emitted.counts, fixture);
  return {
    passed: rawPassed && (emitted?.passed ?? true), rawPassed,
    sourceSha256: fixture.sourceSha256,
    counts: rawCounts,
    rows,
    emitted,
    scope: 'The four printed slots visible at once. Labels and tai were independently audited. Clipped rows and scoring correctness were not inferred.',
  };
}

async function main() {
  const [, , source, output, snapshots] = process.argv;
  if (!source || !output) throw new Error('Usage: node verify-settlement-line-items.mjs <recording> <report.json> [video-snapshots.json]');
  const document = snapshots ? JSON.parse(await readFile(snapshots, 'utf8')) : null;
  const report = await verifySettlementLineItems(source, { document });
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  const emitted = report.emitted && { passed: report.emitted.passed, missingLocators: report.emitted.missingLocators, ...report.emitted.counts };
  console.log(JSON.stringify({ passed: report.passed, ...report.counts, emitted }));
  if (!report.passed) process.exitCode = 1;
}

export async function runCli() {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

if (isCliEntry(import.meta.url)) await runCli();
