import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { majiangTaiwanAtlasPath } from '../src/phase1/majiang-taiwan-tiles.mjs';
import { phaseTwoAdviceDeadline } from '../src/phase2/phase2-contract.mjs';
import { compileStrategyProfile, createStrategyRuntime, DEFAULT_STRATEGY_PROFILE } from '../src/phase2/phase2-strategy.mjs';
import { createPhaseTwoVision } from '../src/phase2/phase2-vision.mjs';
import { readPracticeMelds } from '../src/phase3/practice-melds.mjs';
import { createPracticeObservationReader } from '../src/phase3/practice-observation.mjs';
import { isCliEntry } from '../src/shared/cli-entry.mjs';

const budgetMs = 5000;
const faces = [...'smp'].flatMap(suit => Array.from({ length: 9 }, (_, rank) => String(rank + 1) + suit)).concat([...'ESWNFCP']);
const scoreFields = ['offense', 'dealInRisk', 'nextSeatImpact'];
const roundEnds = new Set(['round.win', 'round.draw', 'round.score']);
const isTime = value => Number.isFinite(value) && value >= 0;

function insideWitness(point, [x, y, width, height], frame) {
  const left = point.x / frame.dpr + frame.clip.x;
  const top = point.y / frame.dpr + frame.clip.y;
  return left >= x && top >= y && left < x + width && top < y + height;
}

function visibleLegalSlots(witnessFrame) {
  if (witnessFrame.covered === true) return [];
  return witnessFrame.rack.filter(tile => tile.selectable === true && tile.exposed === true)
    .map(tile => ({ index: tile.slot, tile: faces[tile.face] ?? null, bounds: tile.rect }));
}

function containsComparisons(candidate) {
  return candidate.legal === 'valid' && scoreFields.every(name => Object.hasOwn(candidate, name) &&
    (candidate[name] === null || typeof candidate[name] === 'object' && !Array.isArray(candidate[name]))) &&
    candidate.offense !== null && typeof candidate.offense === 'object' &&
    Number.isFinite(candidate.offense.shanten) && Number.isFinite(candidate.offense.ukeire) &&
    Array.isArray(candidate.reasons) && candidate.reasons.length > 0 && candidate.reasons.every(reason => typeof reason === 'string' && reason.trim());
}

/**
 * Replay an isolated presentation clock from image frames alone. In the
 * measurement lane, processing time belongs to this Node process; it is
 * deliberately never added to a browser's virtual pre-action time.
 */
export async function replayAdviceFrames(frames, { runId = 'practice-advice-replay', profile = DEFAULT_STRATEGY_PROFILE, style,
  observe = createPracticeObservationReader({ readMelds: readPracticeMelds }), clock = () => performance.now(), onFrame } = {}) {
  const matchId = runId + ':practice';
  const vision = createPhaseTwoVision({ runId, matchId, mediaId: matchId });
  const strategy = createStrategyRuntime(profile, style);
  const replay = [];
  let previousTime = -1;
  for await (const frame of frames) {
    const { id, atMs, width, height, rgb, decodeMs = 0 } = frame;
    assert.ok(isTime(atMs) && atMs > previousTime, 'Captured presentation timestamps must strictly increase.');
    previousTime = atMs;
    const start = clock();
    const { observation, view } = observe({ width, height, rgb, observedAtMs: atMs });
    const events = vision.push({ source: { timeMs: atMs, frameIndex: replay.length }, observedAtMs: atMs,
      availableAtMs: atMs, geometry: { version: width + 'x' + height, width, height }, observation });
    for (const event of events) strategy.observe(event);
    const table = events.at(-1);
    const deadline = phaseTwoAdviceDeadline(table);
    const afterVision = clock();
    const decision = deadline !== null && atMs < deadline ? strategy.recommend(table, atMs) : null;
    const end = clock();
    onFrame?.({ view, events, table, decision, frame: { frameIndex: table.source.frameIndex, observedAtMs: atMs,
      width, height, geometry: { ...table.geometry, foreground: true } } });
    replay.push({ id, atMs, family: view.family, table, decision,
      visualEvidence: { signals: observation.signals, handSlots: observation.handSlots, metadata: observation.evidence },
      processingMs: { decode: decodeMs, observation: afterVision - start, advice: end - afterVision, total: decodeMs + end - start } });
  }
  return replay;
}

function verifyComparison(prediction, legal, frame) {
  const matches = new Map();
  const illegal = [];
  const incomplete = [];
  const unknown = { dealInRisk: 0, nextSeatImpact: 0 };
  for (const candidate of prediction.decision?.candidates ?? []) {
    const slot = prediction.table.turn.candidateSlots?.find(slot => slot.id === candidate.slotId);
    const bounds = slot?.bounds;
    const point = bounds && { x: bounds[0] + Math.floor(bounds[2] / 2), y: bounds[1] + Math.floor(bounds[3] / 2) };
    const physical = point ? legal.filter(tile => insideWitness(point, tile.bounds, frame)) : [];
    const identified = physical.length === 1 ? physical[0] : null;
    if (identified?.tile == null || identified.tile !== slot.tile || candidate.tile !== identified.tile ||
        candidate.legal !== 'valid' || matches.has(identified.index)) {
      illegal.push({ slotId: candidate.slotId, tile: candidate.tile ?? null, point,
        witnessSlots: physical.map(tile => tile.index) });
      continue;
    }
    matches.set(identified.index, candidate.slotId);
    if (!containsComparisons(candidate)) incomplete.push(candidate.slotId);
    if (!Number.isFinite(candidate.dealInRisk?.probability)) unknown.dealInRisk++;
    if (!Number.isFinite(candidate.nextSeatImpact?.probability)) unknown.nextSeatImpact++;
  }
  const missing = legal.filter(tile => !matches.has(tile.index)).map(tile => tile.index);
  const selected = prediction.decision?.recommendedSlotId ?? null;
  const validRecommendation = selected !== null && [...matches.values()].includes(selected);
  const hasReason = typeof prediction.decision?.strategyReason === 'string' && prediction.decision.strategyReason.trim().length > 0;
  return { illegal, missing, incomplete, unknown, validRecommendation, illegalRecommendation: selected !== null && !validRecommendation,
    complete: legal.length > 0 && illegal.length === 0 && missing.length === 0 && incomplete.length === 0 && validRecommendation && hasReason };
}

function ownWindows(witness) {
  const byFrame = new Map();
  const windows = new Map();
  const byEngineSequence = new Map();
  let current = null;
  let eventIndex = 0;
  let previousSequence = 0;
  function advance(event) {
    assert.ok(Number.isSafeInteger(event.seq) && event.seq > previousSequence && isTime(event.atMs), 'Invalid engine event order.');
    previousSequence = event.seq;
    byEngineSequence.set(event.seq, event);
    if (current && (event.type === 'turn.start' || event.type === 'discard' || roundEnds.has(event.type))) {
      current.closedBy = { seq: event.seq, atMs: event.atMs, type: event.type };
      current = null;
    }
    if (event.type === 'discard.wait' && event.details?.seat === 0) {
      current = { id: event.seq, round: event.round, turn: event.turn, visible: [], closedBy: null, expected: false };
      windows.set(current.id, current);
    }
  }
  for (const row of witness.evidence) {
    assert.ok(row.markerCount === 0 && Number.isSafeInteger(row.afterEvent) && isTime(row.atMs),
      'Advice requires an independent, unmarked simulator witness.');
    assert.ok(!byFrame.has(row.frameId), 'Duplicate witness frame.');
    while (eventIndex < witness.engine.length && witness.engine[eventIndex].seq <= row.afterEvent) advance(witness.engine[eventIndex++]);
    const legal = visibleLegalSlots(row);
    if (legal.length) {
      assert.ok(current && row.activeSeat === 0, 'A selectable own rack must belong to an independently tracked wait.');
      current.expected = true;
      current.visible.push(row.frameId);
    }
    byFrame.set(row.frameId, { row, legal, window: current?.id ?? null });
  }
  while (eventIndex < witness.engine.length) advance(witness.engine[eventIndex++]);
  for (const input of witness.decisions) {
    const event = byEngineSequence.get(input.expectedAcknowledgement);
    if (event?.type !== 'discard' || event.details?.seat !== 0) continue;
    const owner = byFrame.get(input.frameId);
    assert.ok(owner?.window != null && windows.get(owner.window).closedBy?.seq === event.seq,
      'A recorded discard must have frame evidence belonging to its own wait.');
    windows.get(owner.window).expected = true;
  }
  return { byFrame, windows: [...windows.values()].filter(window => window.expected) };
}

/** Compare a sealed pixel-only replay with an independently recorded witness. */
export function verifyAdviceCase(entry, witness, replay) {
  assert.equal(entry.seed, witness.seed, 'The witness belongs to another case.');
  assert.equal(witness.evidence.length, entry.frames.length, 'Capture and witness frame counts differ.');
  assert.equal(replay.length, entry.frames.length, 'Incomplete pixel replay.');
  const { byFrame, windows } = ownWindows(witness);
  const details = new Map();
  const totals = { frames: replay.length, windows: windows.length, completeWindows: 0, missedWindows: 0, lateWindows: 0,
    illegalRecommendations: 0, illegalCandidates: 0, missingCandidates: 0, incompleteComparisons: 0,
    missingRecommendations: 0, missingAdviceFrames: 0, unknownDealInRiskProbabilities: 0, unknownNextSeatImpactProbabilities: 0,
    unexpectedAdviceFrames: 0, processingOverruns: 0, actuations: 0,
    maxProcessingMs: 0, maxAdviceProcessingMs: 0, maxVirtualLatencyMs: null };

  for (const [index, prediction] of replay.entries()) {
    const frame = entry.frames[index];
    const expected = byFrame.get(frame.id);
    assert.ok(expected?.row.atMs === frame.atMs && prediction.id === frame.id && prediction.atMs === frame.atMs,
      'Capture, prediction and witness frames must align.');
    const decision = prediction.decision;
    const relevant = expected.legal.length || decision || prediction.table.turn.canDiscard === true;
    const elapsed = prediction.processingMs;
    totals.maxProcessingMs = Math.max(totals.maxProcessingMs, elapsed.total);
    totals.maxAdviceProcessingMs = Math.max(totals.maxAdviceProcessingMs, elapsed.advice);
    if (!relevant) continue;
    if (elapsed.total > budgetMs) totals.processingOverruns++;
    const comparison = verifyComparison(prediction, expected.legal, frame);
    totals.illegalCandidates += comparison.illegal.length;
    totals.missingCandidates += comparison.missing.length;
    totals.incompleteComparisons += comparison.incomplete.length;
    totals.unknownDealInRiskProbabilities += comparison.unknown.dealInRisk;
    totals.unknownNextSeatImpactProbabilities += comparison.unknown.nextSeatImpact;
    if (comparison.illegalRecommendation) totals.illegalRecommendations++;
    if (expected.legal.length && decision && !comparison.validRecommendation) totals.missingRecommendations++;
    if (expected.legal.length && !decision) totals.missingAdviceFrames++;
    if (!expected.legal.length && decision) totals.unexpectedAdviceFrames++;
    details.set(frame.id, { frame: frame.id, screenshot: frame.path, virtualAtMs: frame.atMs, afterEvent: expected.row.afterEvent,
      window: expected.window, family: prediction.family, legalSlots: expected.legal, processingMs: elapsed,
      comparison, visualEvidence: prediction.visualEvidence, input: prediction.table, decision });
  }

  const outcomes = windows.map(window => {
    const first = details.get(window.visible[0]);
    const firstAdvice = window.visible.map(frameId => details.get(frameId)).find(frame => frame?.comparison.complete);
    const latency = firstAdvice && first ? firstAdvice.virtualAtMs - first.virtualAtMs : null;
    // Capture was paused between recording a frame and applying its witness
    // input. Their timestamps may tie; the earlier engine sequence proves
    // the recommendation comes from before the window closed.
    const beforeClose = firstAdvice && window.closedBy && firstAdvice.afterEvent < window.closedBy.seq &&
      firstAdvice.virtualAtMs <= window.closedBy.atMs;
    const status = !firstAdvice || !window.closedBy ? 'missed' : beforeClose && latency <= budgetMs ? 'complete' : 'late';
    if (status === 'complete') totals.completeWindows++;
    else if (status === 'late') totals.lateWindows++;
    else totals.missedWindows++;
    if (latency !== null) totals.maxVirtualLatencyMs = Math.max(totals.maxVirtualLatencyMs ?? 0, latency);
    return { id: window.id, round: window.round, turn: window.turn, independentEligibleFrame: first?.frame ?? null,
      independentEligibleAtMs: first?.virtualAtMs ?? null, closedBy: window.closedBy,
      firstCompleteAdviceFrame: firstAdvice?.frame ?? null, virtualLatencyMs: latency, status };
  });
  const passed = totals.windows > 0 && totals.missedWindows === 0 && totals.lateWindows === 0 &&
    totals.illegalRecommendations === 0 && totals.illegalCandidates === 0 && totals.unexpectedAdviceFrames === 0 &&
    totals.processingOverruns === 0;
  return { seed: entry.seed, purpose: entry.purpose, passed, totals, windows: outcomes, frames: [...details.values()] };
}

function insideManifest(directory, path) {
  assert.ok(typeof path === 'string' && path.length, 'Missing capture evidence path.');
  const absolute = resolve(directory, path);
  const name = relative(directory, absolute);
  assert.ok(name && !isAbsolute(name) && !/^\.\.(?:$|[/\\])/u.test(name), 'Capture files must remain under the manifest directory.');
  return absolute;
}

async function* pixelFiles(entry, directory, PNG) {
  const ids = new Set();
  for (const frame of entry.frames) {
    assert.ok(typeof frame.id === 'string' && frame.id && !ids.has(frame.id) &&
      Number.isFinite(frame.dpr) && frame.dpr > 0 && isTime(frame.clip?.x) && isTime(frame.clip?.y), 'Invalid capture frame locator.');
    ids.add(frame.id);
    const bytes = await readFile(insideManifest(directory, frame.path));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), frame.sha256, 'Capture checksum mismatch: ' + frame.path);
    const started = performance.now();
    const { width, height, data } = PNG.sync.read(bytes);
    assert.deepEqual([width, height], [frame.width, frame.height], 'Capture dimensions differ from the manifest.');
    const rgb = Buffer.allocUnsafe(width * height * 3);
    for (let input = 0, output = 0; input < data.length; input += 4, output += 3) {
      rgb[output] = data[input];
      rgb[output + 1] = data[input + 1];
      rgb[output + 2] = data[input + 2];
    }
    yield { id: frame.id, atMs: frame.atMs, width, height, rgb, decodeMs: performance.now() - started };
  }
}

async function main() {
  const { values } = parseArgs({ options: { manifest: { type: 'string' }, output: { type: 'string' },
    profile: { type: 'string' }, style: { type: 'string' }, help: { type: 'boolean' } } });
  const usage = 'Usage: node scripts/phase3-verify-advice.mjs --manifest <capture manifest> [--output <report.json>] [--profile <style.md>] [--style <name>]';
  if (values.help) return console.log(usage);
  assert.ok(values.manifest, usage);
  assert.ok(existsSync(majiangTaiwanAtlasPath), 'A local simulator tile atlas is required. See scripts/build-majiang-taiwan-atlas.mjs.');
  const require = createRequire(import.meta.url);
  const bundled = join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/pngjs');
  const { PNG } = require(process.env.OPEN_MAHJONG_PNGJS ?? (existsSync(bundled) ? bundled : 'pngjs'));
  const source = resolve(values.manifest);
  const directory = dirname(source);
  const manifest = JSON.parse(await readFile(source, 'utf8'));
  assert.ok(manifest.version === 1 && manifest.source === 'headless-practice-screenshots' &&
    manifest.browserTime === 'playwright-virtual-monotonic' && Array.isArray(manifest.cases) && manifest.cases.length,
  'Expected Phase Three headless capture evidence with a declared virtual clock.');
  const profile = values.profile ? compileStrategyProfile(await readFile(resolve(values.profile), 'utf8')) : DEFAULT_STRATEGY_PROFILE;
  const cases = [];
  for (const [index, entry] of manifest.cases.entries()) {
    assert.ok(Array.isArray(entry.frames) && entry.frames.length, 'A capture case must have frames.');
    const replay = await replayAdviceFrames(pixelFiles(entry, directory, PNG), {
      runId: 'practice-advice-' + (index + 1), profile, style: values.style,
    });
    const witness = JSON.parse(await readFile(insideManifest(directory, entry.witness), 'utf8'));
    const checked = verifyAdviceCase(entry, witness, replay);
    cases.push(checked);
    console.log('Seed ' + entry.seed + ': ' + checked.totals.completeWindows + '/' + checked.totals.windows + ' complete advice windows.');
  }
  const totals = {};
  for (const checked of cases) {
    for (const [key, value] of Object.entries(checked.totals)) {
      if (key.startsWith('max')) totals[key] = value === null ? totals[key] ?? null : Math.max(totals[key] ?? 0, value);
      else totals[key] = (totals[key] ?? 0) + value;
    }
  }
  const report = { version: 1, source, evidenceMode: 'pixel-only-headless-replay', passed: cases.every(checked => checked.passed),
    windowsLiveTimingVerified: false, clockDomains: { virtualLatencyMs: manifest.browserTime,
      processingMs: 'node-process-monotonic', combined: false },
    profile: { name: profile.name, version: profile.version, style: values.style ?? profile.defaultStyle }, totals, cases };
  const output = resolve(values.output ?? join(directory, 'advice-report.json'));
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  console.log(output);
  if (!report.passed) process.exitCode = 1;
}

if (isCliEntry(import.meta.url)) await main();
