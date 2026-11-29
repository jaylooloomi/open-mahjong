import { isCliEntry } from '../src/shared/cli-entry.mjs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { readSnapshotDocument } from '../src/phase1/read-snapshots.mjs';

const shared = [
  'roundWind', 'roundDealerWind', 'seatWind', 'activeSeat',
  'remainingTiles', 'countdownSeconds', 'actionPrompts', 'discardMarker',
];
const personal = ['concealedCount', 'hand', 'discards', 'melds', 'flowers'];
const sideFields = ['visibleMeldGroups', 'flowerDisplay'];
const states = ['observed', 'partial', 'hidden', 'unknown'];

function partiallyUnknown(value) {
  return value !== null && typeof value === 'object' &&
    Object.values(value).some(entry => entry === null || partiallyUnknown(entry));
}

function kind(path, value, issues) {
  if (issues.get(path) === 'hidden') return 'hidden';
  if (value == null) return 'unknown';
  if (issues.has(path) || partiallyUnknown(value)) return 'partial';
  return 'observed';
}

export function measureCoverage(input) {
  const document = readSnapshotDocument(input);
  if (document.source.kind !== 'video') throw new Error('Coverage report expects a video snapshot document.');
  const coverage = new Map();
  function register(path, scope, accessor) {
    coverage.set(path, { path, scope, accessor, milliseconds: Object.fromEntries(states.map(state => [state, 0])) });
  }
  for (const key of shared) register('/' + key, 'table', state => state[key]);
  for (const [index, position] of ['bottom', 'left', 'top', 'right'].entries()) {
    const keys = index === 0 ? personal : [...personal, ...sideFields, 'visibleMeldFaces'];
    for (const key of keys) register('/seats/' + index + '/' + key, position, state => state.seats[index][key]);
  }

  const observationMs = {};
  let tableMs = 0;
  const prompts = { visibleMs: 0, labelsKnownMs: 0, labelsPartialMs: 0, labelsUnknownMs: 0 };
  const sideMeldFaces = {
    left: { visibleGroupsMs: 0, someFacesMs: 0 },
    right: { visibleGroupsMs: 0, someFacesMs: 0 },
  };
  const topMeldFaces = { visibleGroupsMs: 0, someFacesMs: 0 };
  for (let index = 0; index + 1 < document.snapshots.length; index++) {
    const { state, source } = document.snapshots[index];
    const next = document.snapshots[index + 1];
    const span = next.source.timeMs - source.timeMs;
    if (span <= 0) continue;
    const observation = ['table', 'settlement'].includes(state.observation) ? state.observation : 'unknown';
    observationMs[observation] = (observationMs[observation] ?? 0) + span;
    if (observation !== 'table') continue;
    tableMs += span;
    if (state.actionPrompts?.visible === true) {
      prompts.visibleMs += span;
      if (!Array.isArray(state.actionPrompts.labels)) prompts.labelsUnknownMs += span;
      else if (state.actionPrompts.buttons?.some(button => button.label === null || button.enabled === null)) {
        prompts.labelsPartialMs += span;
      } else prompts.labelsKnownMs += span;
    }
    for (const index of [1, 2, 3]) {
      const seat = state.seats[index];
      if (!(seat.visibleMeldGroups > 0) && !seat.visibleMeldFaces?.length) continue;
      const row = index === 2 ? topMeldFaces : sideMeldFaces[seat.position];
      row.visibleGroupsMs += span;
      if (seat.visibleMeldFaces?.some(group => group.faces.some(Boolean))) row.someFacesMs += span;
    }
    const issues = new Map(state.issues.map(issue => [issue.path, issue.reason]));
    for (const row of coverage.values()) {
      row.milliseconds[kind(row.path, row.accessor(state), issues)] += span;
    }
  }

  return {
    source: document.source,
    method: 'Each retained snapshot covers its own time until the next retained snapshot. Field totals use table time only. Duration coverage is not recognition accuracy.',
    observationMs,
    tableMs,
    contexts: { prompts, sideMeldFaces, topMeldFaces },
    fields: [...coverage.values()].map(({ accessor, ...row }) => ({
      ...row,
      fractions: Object.fromEntries(states.map(key => [key, tableMs > 0 ? row.milliseconds[key] / tableMs : null])),
    })),
  };
}

async function main() {
  const [, , input, output] = process.argv;
  if (!input || !output) throw new Error('Usage: node coverage-report.mjs <video-snapshots.json> <coverage.json>');
  const report = measureCoverage(await readFile(input, 'utf8'));
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ tableMs: report.tableMs, fields: report.fields.length }));
}

export async function runCli() {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

if (isCliEntry(import.meta.url)) await runCli();
