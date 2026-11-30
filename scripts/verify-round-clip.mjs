import { isCliEntry } from '../src/shared/cli-entry.mjs';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { isDeepStrictEqual, parseArgs, promisify } from 'node:util';
import { mediaToolPath } from '../src/shared/media.mjs';
import { readSnapshotDocument, snapshotAtAnchor } from '../src/phase1/read-snapshots.mjs';

const runFile = promisify(execFile);
const maxProbeBytes = 16 * 1024 * 1024;
const millisecondTolerance = 0.002;

function check(condition, message) {
  if (!condition) throw new Error(message);
}

async function digestFile(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function roundRatio(numerator, denominator) {
  const magnitude = numerator < 0n ? -numerator : numerator;
  const rounded = (magnitude + denominator / 2n) / denominator;
  return numerator < 0n ? -rounded : rounded;
}

function packetTimeline(metadata, packets) {
  const stream = metadata.streams?.[0];
  const timeBase = /^([1-9]\d*)\/([1-9]\d*)$/u.exec(stream?.time_base);
  const startTime = /^(-?)(\d+)(?:\.(\d{1,6}))?$/u.exec(metadata.format?.start_time ?? '0');
  check(timeBase && startTime, 'Video needs a valid time base and presentation origin.');
  const [, sign, seconds, fraction = ''] = startTime;
  const microseconds = BigInt(sign + seconds + fraction.padEnd(6, '0'));
  const numerator = BigInt(timeBase[1]);
  const denominator = BigInt(timeBase[2]);
  const origin = roundRatio(microseconds * denominator, 1000000n * numerator);
  const raw = packets.trim().split(/\r?\n/u);
  check(raw.length === Number(stream.nb_frames) && raw.every(line => /^-?\d+$/u.test(line)),
    'Video needs one packet presentation timestamp for every declared video frame.');
  // H.264 B frames appear in decode order in the packet list.
  const pts = raw.map(line => BigInt(line) - origin).sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  check(pts.every((value, index) => index === 0 || value > pts[index - 1]),
    'Video has duplicate presentation timestamps.');
  check(Number.isSafeInteger(stream.start_pts) && Number.isSafeInteger(stream.duration_ts) && stream.duration_ts > 0,
    'Video needs an integral presentation end.');
  return {
    pts, numerator, denominator, end: BigInt(stream.start_pts) + BigInt(stream.duration_ts) - origin,
    width: stream.width, height: stream.height, codec: stream.codec_name,
  };
}

async function probeTimeline(file) {
  const probe = async (args) => (await runFile(mediaToolPath('ffprobe'), [
    '-v', 'error', '-select_streams', 'v:0', ...args, file,
  ], { windowsHide: true, maxBuffer: maxProbeBytes })).stdout;
  const [metadata, packets] = await Promise.all([
    probe(['-show_entries', 'stream=codec_name,width,height,time_base,start_pts,duration_ts,nb_frames:format=start_time', '-of', 'json']),
    probe(['-show_entries', 'packet=pts', '-of', 'csv=p=0']),
  ]);
  return packetTimeline(JSON.parse(metadata), packets);
}

function ms(timeline, ticks) {
  return Number(ticks) * Number(timeline.numerator) * 1000 / Number(timeline.denominator);
}

export function verifyPacketWindow(original, clip, firstFrame, endFrame) {
  check(Number.isSafeInteger(firstFrame) && firstFrame >= 0 && Number.isSafeInteger(endFrame)
    && endFrame > firstFrame && endFrame <= original.pts.length, 'Original frame range is invalid.');
  check(clip.pts.length === endFrame - firstFrame, 'Clip frame count differs from the original frame range.');
  check(clip.pts[0] === 0n, 'Clip presentation must start at zero.');
  const originalStart = original.pts[firstFrame];
  const originalEnd = original.pts[endFrame] ?? original.end;
  const fromClip = clip.numerator * original.denominator;
  const fromOriginal = original.numerator * clip.denominator;
  for (let index = 0; index < clip.pts.length; index++) {
    check(clip.pts[index] * fromClip === (original.pts[firstFrame + index] - originalStart) * fromOriginal,
      'Presentation timestamp mismatch at clip frame ' + index + '.');
  }
  check(clip.end * fromClip === (originalEnd - originalStart) * fromOriginal,
    'Clip video duration differs from the original frame range.');
  return {
    sourceFirstFrame: firstFrame, sourceEndFrameExclusive: endFrame, framesCompared: clip.pts.length,
    sourceOffsetMs: ms(original, originalStart),
    sourceEndMsExclusive: ms(original, originalEnd),
    clipVideoDurationMs: ms(clip, clip.end),
    sourceTimeBase: original.numerator + '/' + original.denominator,
    clipTimeBase: clip.numerator + '/' + clip.denominator,
  };
}

async function sealedReference(directory, originalSha, id) {
  const manifest = JSON.parse(await readFile(join(directory, 'delivery-manifest.json'), 'utf8'));
  check(manifest.schemaVersion === 1, 'Unsupported reference delivery manifest.');
  const load = async name => {
    const bytes = await readFile(join(directory, name));
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const seal = manifest.files?.[name];
    check(seal?.bytes === bytes.length && seal.sha256 === sha256, 'Reference has changed since sealing: ' + name);
    const document = JSON.parse(bytes.toString('utf8'));
    check(document.source?.kind === 'video' && document.source.sha256 === originalSha,
      'Reference belongs to a different original video: ' + name);
    const selected = document.rounds?.filter(round => round.id === id);
    check(selected?.length === 1, 'Reference does not contain exactly one round with ID ' + id + '.');
    return { sha256, round: selected[0], rounds: document.rounds };
  };
  const [review, audit] = await Promise.all([load('review.json'), load('round-audit.json')]);
  const { round } = review;
  check(round.status === 'complete' && audit.round.status === round.status && audit.round.outcome === round.outcome
    && isDeepStrictEqual(audit.round.start, round.opening?.source)
    && isDeepStrictEqual(audit.round.end, round.ending?.source)
    && audit.round.outcomeEvidence === round.ending?.proof, 'Sealed source review and round audit do not agree.');
  const index = audit.rounds.indexOf(audit.round);
  const previous = audit.rounds[index - 1] ?? null;
  const next = audit.rounds[index + 1] ?? null;
  const previousReview = review.rounds.find(item => item.id === previous?.id) ?? null;
  return { round, previous, previousReview, next, seals: { reviewSha256: review.sha256, roundAuditSha256: audit.sha256 } };
}

export async function readRoundClipReference(original, referenceDir, roundId) {
  const [timeline, sha256] = await Promise.all([probeTimeline(original), digestFile(original)]);
  return { timeline, ...await sealedReference(referenceDir, sha256, roundId) };
}

function locatorFits(source, timeline) {
  return Number.isFinite(source?.timeMs) && Number.isSafeInteger(source.frameIndex) && timeline.pts[source.frameIndex] !== undefined
    && Math.abs(source.timeMs - ms(timeline, timeline.pts[source.frameIndex])) <= millisecondTolerance;
}

function validateAnalysis(document, analysis, clip, clipSha256) {
  const { snapshots, rounds, source, revisions } = document;
  const summary = rounds.map(({ id, outcome, status }) => ({ id, outcome, status }));
  check(source.kind === 'video' && source.sha256 === clipSha256 && isDeepStrictEqual(source, analysis.source),
    'Recognition artifacts do not describe this clip.');
  check(analysis.structuralValidation === 'passed' && analysis.snapshots === snapshots.length
    && isDeepStrictEqual(analysis.rounds, summary) && revisions.length === 0,
  'Recognition report and unedited snapshots disagree.');
  const coverage = analysis.coverage;
  check(coverage?.startMs === 0 && coverage.endMs === null && coverage.sampleIntervalMs === 0
    && coverage.framesAnalyzed === clip.pts.length, 'Recognition report does not cover the entire clip frame by frame.');
  check(snapshots[0].sequence === 0 && snapshots[0].source.frameIndex === 0
    && snapshots.at(-1).source.frameIndex === clip.pts.length - 1
    && snapshots.every(snapshot => locatorFits(snapshot.source, clip)),
  'Recognition snapshots do not map to the clip presentation timeline.');
  return { framesAnalyzed: coverage.framesAnalyzed, snapshots: snapshots.length, rounds: summary };
}

function settlementValues(settlement) {
  return {
    values: Object.values(settlement?.display?.fields ?? {}).map(({ label, text, value }) => ({ label, text, value })),
    roles: Object.values(settlement?.roles ?? {}).filter(Boolean).map(({ position, label }) => ({ position, label })),
    deltas: Object.values(settlement?.currencyDeltas ?? {}).filter(Boolean).map(({ position, text, value }) => ({ position, text, value })),
    lineItems: (settlement?.visibleLineItems ?? []).map(({ slot, label, tai }) => ({ slot, label, tai })),
  };
}

function compareRound({ document, reference, original, clip, mapping }) {
  const firstFrame = mapping.sourceFirstFrame;
  const contains = locator => locator.frameIndex >= firstFrame && locator.frameIndex < mapping.sourceEndFrameExclusive;
  const toClip = locator => ({
    timeMs: ms(clip, clip.pts[locator.frameIndex - firstFrame]),
    frameIndex: locator.frameIndex - firstFrame,
  });
  const toOriginal = locator => locator ? {
    timeMs: ms(original, original.pts[firstFrame + locator.frameIndex]),
    frameIndex: firstFrame + locator.frameIndex,
  } : null;
  const offsets = locator => locator ? {
    clip: locator, original: toOriginal(locator),
  } : null;
  const reviewAnchors = [reference.opening?.source, reference.ending?.source, reference.displayedSettlement?.source,
    reference.postResultReveal?.source, reference.postResultReveal?.through].filter(Boolean);
  check(reviewAnchors.every(locator => locatorFits(locator, original)), 'Sealed source proof does not match original presentation timestamps.');
  check(contains(reference.opening.source) && contains(reference.ending.source), 'The clip does not contain the full independently reviewed round.');

  const differences = [];
  function compare(field, expected, observed) {
    if (!isDeepStrictEqual(expected, observed)) differences.push({ field, expected, observed });
  }

  compare('detectedRoundCount', 1, document.rounds.length);
  const round = document.rounds.find(item => item.start?.frameIndex === reference.opening.source.frameIndex - firstFrame)
    ?? document.rounds[0];
  const first = document.snapshots.find(snapshot => snapshot.sequence === round?.firstSnapshot);
  const last = document.snapshots.find(snapshot => snapshot.sequence === round?.lastSnapshot);
  compare('status', reference.status, round?.status ?? null);
  compare('outcome', reference.outcome, round?.outcome ?? null);
  compare('opening.originalFrame', reference.opening.source.frameIndex, toOriginal(round?.start)?.frameIndex ?? null);
  compare('ending.originalFrame', reference.ending.source.frameIndex, toOriginal(round?.end)?.frameIndex ?? null);
  compare('opening.firstDiscardSignal', true, first?.signals?.firstDiscard === true);
  compare('opening.discard.position', reference.opening.position, first?.state.discardAnimation?.position ?? null);
  if (reference.opening.tile !== null) {
    compare('opening.discard.tile', reference.opening.tile, first?.state.discardAnimation?.tile ?? null);
  }
  compare('ending.resultSignal', reference.outcome, last?.signals?.roundResult ?? null);
  compare('ending.proof', reference.ending.proof, last?.state.settlement?.kind ?? null);

  const expectedSettlement = reference.displayedSettlement;
  let settlement = null;
  if (expectedSettlement) {
    const inClip = contains(expectedSettlement.source);
    settlement = { original: expectedSettlement.source, inClip };
    if (inClip) {
      const clipLocator = toClip(expectedSettlement.source);
      const anchor = snapshotAtAnchor(document.snapshots, clipLocator.frameIndex, clipLocator.timeMs);
      const observed = settlementValues(anchor?.state.settlement);
      Object.assign(settlement, { clip: clipLocator, snapshotSequence: anchor?.sequence ?? null, observed });
      for (const field of ['values', 'roles', 'deltas', 'lineItems']) {
        for (const expected of expectedSettlement[field] ?? []) {
          const identity = field === 'values' ? 'label' : field === 'lineItems' ? 'slot' : 'position';
          const found = observed[field].find(item => item[identity] === expected[identity]);
          compare('settlement.' + field + '.' + expected[identity], expected, found ?? null);
        }
      }
    }
  }
  const reveal = reference.postResultReveal;
  return {
    passed: differences.length === 0,
    referenceRound: { id: reference.id, status: reference.status, outcome: reference.outcome,
      opening: reference.opening, ending: reference.ending },
    detectedRound: round ? { id: round.id, status: round.status, outcome: round.outcome,
      opening: offsets(round.start), ending: offsets(round.end) } : null,
    postResult: {
      settlement,
      reveal: reveal ? { firstOriginal: reveal.source, lastOriginal: reveal.through,
        inClip: contains(reveal.source) && contains(reveal.through), verification: 'source-reference-coverage' } : null,
    },
    differences,
  };
}

export function verifyRoundEventLocators(stream, { document, original, clip, mapping }) {
  const bySequence = new Map(document.snapshots.map(snapshot => [snapshot.sequence, snapshot]));
  const round = document.rounds.find(item => item.id === stream.round?.id);
  check(stream.schemaVersion === 1 && isDeepStrictEqual(stream.source, document.source)
    && round && stream.round.status === round.status && stream.round.outcome === round.outcome,
  'Event stream does not describe the analyzed video round.');
  check(stream.offsets?.frameIndex === mapping.sourceFirstFrame && Number.isFinite(stream.offsets.timeMs)
    && Math.abs(stream.offsets.timeMs - mapping.sourceOffsetMs) <= millisecondTolerance,
  'Event source offsets differ from the video trim.');
  let locatorsChecked = 0;
  function checkLocator(locator) {
    const snapshot = bySequence.get(locator?.snapshotSequence);
    check(snapshot && locatorFits(locator, clip)
      && locator.frameIndex === snapshot.source.frameIndex
      && Math.abs(locator.timeMs - snapshot.source.timeMs) <= millisecondTolerance
      && locator.originalFrameIndex === mapping.sourceFirstFrame + locator.frameIndex
      && locatorFits({ frameIndex: locator.originalFrameIndex, timeMs: locator.originalTimeMs }, original),
    'Event locator does not match the clip snapshot and original video frame.');
    locatorsChecked++;
    return snapshot;
  }
  check(checkLocator(stream.round.start).sequence === round.firstSnapshot
    && checkLocator(stream.round.end).sequence === round.lastSnapshot, 'Event stream round boundaries differ from the snapshots.');
  check(Array.isArray(stream.events), 'Event stream needs an event list.');
  const counts = new Map();
  let priorSnapshot = -1;
  for (const [sequence, event] of stream.events.entries()) {
    const source = checkLocator(event.source);
    check(event.sequence === sequence && source.sequence >= priorSnapshot && typeof event.type === 'string',
      'Event stream sequence must follow source presentation order.');
    priorSnapshot = source.sequence;
    counts.set(event.type, (counts.get(event.type) ?? 0) + 1);
    if (event.type === 'post-result-settlement') {
      check(event.phase === 'post-result' && source.sequence > round.lastSnapshot && source.roundId === null
        && source.state.observation === 'settlement' && !source.signals?.gap
        && source.state.settlement?.outcome === round.outcome && isDeepStrictEqual(event.settlement, source.state.settlement),
      'Post-result event does not match its visible clip settlement snapshot.');
    } else {
      check(source.roundId === round.id, 'In-round event references a snapshot outside the round.');
    }
    if (event.type === 'round-start') {
      check(source.sequence === round.firstSnapshot, 'Round-start event references the wrong opening.');
    }
    if (event.type === 'round-end') {
      check(source.sequence === round.lastSnapshot && event.outcome === round.outcome
        && event.settlementKind === (source.state.settlement?.kind ?? null), 'Round-end event references the wrong result.');
    }
    if (event.type === 'discard-animation') {
      const through = checkLocator(event.through);
      check(through.roundId === round.id && through.sequence >= source.sequence
        && event.position === source.state.discardAnimation?.position && event.position === through.state.discardAnimation?.position
        && (event.tile === null || event.tile === source.state.discardAnimation?.tile)
        && isDeepStrictEqual(event.bounds, source.state.discardAnimation?.bounds ?? null),
      'Discard animation interval does not match observed snapshots.');
      if (event.identified) {
        const identified = checkLocator(event.identified.source);
        check(identified.roundId === round.id && identified.sequence >= source.sequence && identified.sequence <= through.sequence
          && event.position === identified.state.discardAnimation?.position
          && event.identified.tile === identified.state.discardAnimation?.tile
          && isDeepStrictEqual(event.identified.bounds, identified.state.discardAnimation?.bounds ?? null),
        'Identified discard evidence does not match its clip snapshot.');
      }
    }
  }
  check(counts.get('round-start') === 1 && counts.get('round-end') === 1, 'Event stream needs one opening and one ending.');
  return { events: stream.events.length, locatorsChecked, byType: Object.fromEntries(counts) };
}

export async function verifyRoundClip({ original, clip, snapshots, analysis, referenceDir, round, firstFrame, endFrame,
  events, recognitionCommit }) {
  check(recognitionCommit === undefined || /^[a-f0-9]{40}$/u.test(recognitionCommit),
    'Recognition commit must be a full Git commit SHA.');
  const [originalPts, clipPts, originalSha256, clipSha256, rawSnapshots, rawAnalysis, rawEvents] = await Promise.all([
    probeTimeline(original), probeTimeline(clip), digestFile(original), digestFile(clip),
    readFile(snapshots), readFile(analysis), events ? readFile(events) : null,
  ]);
  const document = readSnapshotDocument(rawSnapshots.toString('utf8'));
  const { round: reference, seals } = await sealedReference(referenceDir, originalSha256, round);
  const mapping = verifyPacketWindow(originalPts, clipPts, firstFrame, endFrame);
  check(clipPts.width === originalPts.width && clipPts.height === originalPts.height,
    'Clip and original have different video dimensions.');
  const coverage = validateAnalysis(document, JSON.parse(rawAnalysis), clipPts, clipSha256);
  const recognition = compareRound({ document, reference, original: originalPts, clip: clipPts, mapping });
  const eventValidation = rawEvents ? {
    ...verifyRoundEventLocators(JSON.parse(rawEvents), { document, original: originalPts, clip: clipPts, mapping }),
    sha256: createHash('sha256').update(rawEvents).digest('hex'),
  } : null;
  return {
    schemaVersion: 1, passed: recognition.passed,
    ...(recognitionCommit ? { recognitionCommit, recognitionCommitVerification: 'declared-by-runner' } : {}),
    technical: {
      passed: true, mapping,
      original: { name: basename(original), sha256: originalSha256 },
      clip: { name: basename(clip), sha256: clipSha256, width: clipPts.width, height: clipPts.height, codec: clipPts.codec },
      snapshotsSha256: createHash('sha256').update(rawSnapshots).digest('hex'),
      analysisSha256: createHash('sha256').update(rawAnalysis).digest('hex'),
      coverage, sealedReference: seals, ...(eventValidation ? { eventValidation } : {}),
    },
    recognition,
  };
}

async function main() {
  const names = ['original', 'clip', 'snapshots', 'analysis', 'reference-dir', 'round', 'first-frame', 'end-frame', 'output'];
  const optional = ['events', 'recognition-commit'];
  const { values } = parseArgs({ options: Object.fromEntries([...names, ...optional].map(name => [name, { type: 'string' }])) });
  check(names.every(name => values[name]?.trim()), 'Usage: node scripts/verify-round-clip.mjs '
    + names.map(name => '--' + name + ' <value>').join(' ') + optional.map(name => ' [--' + name + ' <value>]').join(''));
  const report = await verifyRoundClip({
    original: values.original, clip: values.clip, snapshots: values.snapshots, analysis: values.analysis,
    referenceDir: values['reference-dir'], round: values.round,
    firstFrame: Number(values['first-frame']), endFrame: Number(values['end-frame']),
    events: values.events, recognitionCommit: values['recognition-commit'],
  });
  await writeFile(values.output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ passed: report.passed, framesCompared: report.technical.mapping.framesCompared,
    differences: report.recognition.differences, output: resolve(values.output) }));
  if (!report.passed) process.exitCode = 1;
}

export async function runCli() {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

if (isCliEntry(import.meta.url)) await runCli();
