import { execFile } from 'node:child_process';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { buildRoundEvents } from './export-round-events.mjs';
import { mediaToolPath } from './media.mjs';
import { readSnapshotDocument } from './read-snapshots.mjs';
import { readRoundClipReference, verifyRoundClip } from './verify-round-clip.mjs';

const runFile = promisify(execFile);
const defaultEngine = dirname(fileURLToPath(import.meta.url));
const prerollMs = 2000;
const postrollMs = 500;

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function packetTimeMs(timeline, pts) {
  return Number(pts) * Number(timeline.numerator) * 1000 / Number(timeline.denominator);
}

function frameAtOrAfter(timeline, timeMs) {
  let first = 0;
  let end = timeline.pts.length;
  while (first < end) {
    const middle = Math.floor((first + end) / 2);
    if (packetTimeMs(timeline, timeline.pts[middle]) < timeMs) first = middle + 1;
    else end = middle;
  }
  return first;
}

export function planRoundClip({ timeline, round, previous, previousReview, next }, { firstFrame, endFrame } = {}) {
  function frameAt(locator) {
    const index = locator?.frameIndex;
    check(Number.isSafeInteger(index) && timeline.pts[index] !== undefined
      && Number.isFinite(locator.timeMs) && Math.abs(locator.timeMs - packetTimeMs(timeline, timeline.pts[index])) <= 0.002,
    'An independently reviewed source frame is absent from the original video timeline.');
    return index;
  }

  const opening = frameAt(round.opening.source);
  const ending = frameAt(round.ending.source);
  const previousResult = previous?.end ?? previous?.lastObserved;
  const priorReveal = previousReview?.postResultReveal?.through;
  const minimum = Math.max(frameAtOrAfter(timeline, 0), previousResult ? frameAt(previousResult) + 1 : 0,
    priorReveal ? frameAt(priorReveal) + 1 : 0);
  const maximum = next ? frameAt(next.start ?? next.firstObserved) : timeline.pts.length;
  check(minimum <= opening && opening <= ending && ending < maximum, 'The reviewed round overlaps a neighboring round.');

  const reveal = round.postResultReveal?.through;
  const settlement = round.displayedSettlement;
  const revealFrame = reveal ? frameAt(reveal) : ending;
  const settlementFrame = settlement ? frameAt(settlement.source) : ending;
  const desiredEnd = Math.max(round.ending.source.timeMs, reveal?.timeMs ?? 0,
    settlement ? settlement.source.timeMs + (settlement.visibleForMs ?? 0) : 0) + postrollMs;
  const start = firstFrame ?? Math.max(minimum, frameAtOrAfter(timeline, round.opening.source.timeMs - prerollMs));
  const end = endFrame ?? Math.min(maximum, Math.max(ending + 1, revealFrame + 1, settlementFrame + 1,
    frameAtOrAfter(timeline, desiredEnd)));
  check(Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= minimum && end <= maximum,
    'The requested clip extends outside the source or crosses a neighboring round.');
  check(start <= opening && ending < end, 'The requested clip must contain both reviewed round boundaries.');

  return {
    firstFrame: start,
    endFrame: end,
    sourceOffsetMs: packetTimeMs(timeline, timeline.pts[start]),
    sourceEndMs: packetTimeMs(timeline, timeline.pts[end] ?? timeline.end),
    relativeOpeningFrame: opening - start,
    sourceTimeBase: { numerator: timeline.numerator, denominator: timeline.denominator },
  };
}

export function roundClipFfmpegArgs(original, clip, plan, hasAudio) {
  const { firstFrame, endFrame, sourceOffsetMs, sourceEndMs, sourceTimeBase } = plan;
  const { numerator, denominator } = sourceTimeBase;
  check(numerator > 0n && numerator <= 2147483647n && denominator > 0n && denominator <= 2147483647n,
    'Original video time base cannot be written to MP4.');
  const args = [
    '-nostdin', '-hide_banner', '-loglevel', 'error', '-n', '-copyts', '-start_at_zero', '-noautorotate', '-i', original,
    '-map', '0:v:0', '-vf', 'trim=start_frame=' + firstFrame + ':end_frame=' + endFrame + ',setpts=PTS-STARTPTS',
    '-c:v', 'libx264', '-preset', 'fast', '-crf', '17', '-pix_fmt', 'yuv420p', '-fps_mode', 'passthrough',
    '-enc_time_base', numerator + ':' + denominator, '-video_track_timescale', String(denominator),
  ];
  if (hasAudio) {
    const start = (sourceOffsetMs / 1000).toFixed(12);
    const end = (sourceEndMs / 1000).toFixed(12);
    args.push('-map', '0:a:0', '-af', 'atrim=start=' + start + ':end=' + end + ',asetpts=PTS-' + start + '/TB',
      '-c:a', 'aac', '-b:a', '128k');
  }
  return [...args, '-movflags', '+faststart', clip];
}

async function hasAudioStream(video) {
  const { stdout } = await runFile(mediaToolPath('ffprobe'), ['-v', 'error', '-select_streams', 'a:0',
    '-show_entries', 'stream=index', '-of', 'csv=p=0', video], { windowsHide: true });
  return stdout.trim().length > 0;
}

async function writeNewJson(path, document) {
  await writeFile(path, JSON.stringify(document, null, 2) + '\n', { flag: 'wx' });
}

export async function deliverRoundClip({ original, referenceDir, round, output, engine = defaultEngine,
  recognitionCommit, firstFrame, endFrame }) {
  const originalPath = resolve(original);
  const directory = resolve(output);
  const enginePath = resolve(engine);
  const cli = join(enginePath, 'cli.mjs');
  check(recognitionCommit === undefined || /^[a-f0-9]{40}$/u.test(recognitionCommit),
    'Recognition commit must be a full Git commit SHA.');
  const [reference, hasAudio] = await Promise.all([
    readRoundClipReference(originalPath, resolve(referenceDir), round), hasAudioStream(originalPath), access(cli),
  ]);
  const plan = planRoundClip(reference, { firstFrame, endFrame });
  await mkdir(dirname(directory), { recursive: true });
  await mkdir(directory);

  const clip = join(directory, 'round.mp4');
  const snapshots = join(directory, 'clip-snapshots.json');
  const analysis = join(directory, 'clip-analysis.json');
  const eventPath = join(directory, 'events.json');
  const validation = join(directory, 'clip-validation.json');
  await runFile(mediaToolPath('ffmpeg'), roundClipFfmpegArgs(originalPath, clip, plan, hasAudio), { windowsHide: true });
  await runFile(process.execPath, [cli, 'video', clip, '--output', snapshots, '--report', analysis],
    { cwd: enginePath, windowsHide: true });

  const document = readSnapshotDocument(await readFile(snapshots, 'utf8'));
  const selected = document.rounds.find(item => item.start?.frameIndex === plan.relativeOpeningFrame) ?? document.rounds[0];
  let eventStream = null;
  if (selected?.status === 'complete') {
    eventStream = buildRoundEvents(document, {
      roundId: selected.id, sourceOffsetMs: plan.sourceOffsetMs, sourceOffsetFrame: plan.firstFrame,
    });
    await writeNewJson(eventPath, eventStream);
  }
  const report = await verifyRoundClip({
    original: originalPath, clip, snapshots, analysis, referenceDir: resolve(referenceDir), round, recognitionCommit,
    firstFrame: plan.firstFrame, endFrame: plan.endFrame, events: eventStream ? eventPath : undefined,
  });
  await writeNewJson(validation, report);
  return {
    passed: report.passed,
    output: directory,
    round, clip, snapshots, analysis, events: eventStream ? eventPath : null, validation,
    eventCount: eventStream?.events.length ?? 0,
    frameCount: report.technical.mapping.framesCompared,
    differences: report.recognition.differences,
  };
}

async function main() {
  const required = ['original', 'reference-dir', 'round', 'output'];
  const optional = ['engine', 'recognition-commit', 'first-frame', 'end-frame'];
  const { values } = parseArgs({ options: Object.fromEntries([...required, ...optional].map(name => [name, { type: 'string' }])) });
  check(required.every(name => values[name]?.trim()), 'Usage: node deliver-round-clip.mjs '
    + required.map(name => '--' + name + ' <value>').join(' ')
    + optional.map(name => ' [--' + name + ' <value>]').join(''));
  check(optional.every(name => values[name] === undefined || values[name].trim()), 'Optional arguments must have a nonempty value.');
  const result = await deliverRoundClip({
    original: values.original, referenceDir: values['reference-dir'], round: values.round, output: values.output,
    engine: values.engine, recognitionCommit: values['recognition-commit'],
    firstFrame: values['first-frame'] === undefined ? undefined : Number(values['first-frame']),
    endFrame: values['end-frame'] === undefined ? undefined : Number(values['end-frame']),
  });
  console.log(JSON.stringify(result));
  if (!result.passed) process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
