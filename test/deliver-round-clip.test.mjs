import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deliverRoundClip, planRoundClip, roundClipFfmpegArgs, verifyRecognitionEngine } from '../scripts/deliver-round-clip.mjs';

const anchor = frameIndex => ({ frameIndex, timeMs: frameIndex * 100 });

function fixture() {
  return {
    timeline: { pts: Array.from({ length: 100 }, (_, index) => BigInt(index * 2)), numerator: 1n, denominator: 20n, end: 200n },
    round: {
      opening: { source: anchor(30) },
      ending: { source: anchor(50) },
      displayedSettlement: { source: anchor(55), visibleForMs: 250 },
      postResultReveal: { through: anchor(65) },
    },
    previous: { end: anchor(15) },
    previousReview: { postResultReveal: { through: anchor(19) } },
    next: { start: anchor(69) },
  };
}

test('includes the selected round and its visible ending, constrained by neighboring rounds', () => {
  const reference = fixture();
  assert.deepEqual(planRoundClip(reference), {
    firstFrame: 20, endFrame: 69, sourceOffsetMs: 2000, sourceEndMs: 6900,
    relativeOpeningFrame: 10, sourceTimeBase: { numerator: 1n, denominator: 20n },
  });
  assert.deepEqual(planRoundClip({ ...reference, previous: null, previousReview: null, next: null }), {
    firstFrame: 10, endFrame: 70, sourceOffsetMs: 1000, sourceEndMs: 7000,
    relativeOpeningFrame: 20, sourceTimeBase: { numerator: 1n, denominator: 20n },
  });
  const partialNeighbors = {
    ...reference, previous: { lastObserved: anchor(24) },
    next: { firstObserved: anchor(66) },
  };
  assert.equal(planRoundClip(partialNeighbors).firstFrame, 25);
  assert.equal(planRoundClip(partialNeighbors).endFrame, 66);
  const finalRound = { ...reference, next: null, round: {
    ...reference.round, postResultReveal: { through: anchor(99) },
  } };
  assert.equal(planRoundClip(finalRound).sourceEndMs, 10000);
});

test('checks explicit cuts and refuses a bad or missing reference anchor', () => {
  const reference = fixture();
  assert.equal(planRoundClip(reference, { firstFrame: 30, endFrame: 51 }).relativeOpeningFrame, 0);
  assert.throws(() => planRoundClip(reference, { firstFrame: 19 }), /crosses a neighboring round/);
  assert.throws(() => planRoundClip(reference, { endFrame: 70 }), /crosses a neighboring round/);
  assert.throws(() => planRoundClip(reference, { firstFrame: 31 }), /both reviewed round boundaries/);
  assert.throws(() => planRoundClip(reference, { endFrame: 50 }), /both reviewed round boundaries/);
  assert.throws(() => planRoundClip({ ...reference, next: { firstObserved: null } }), /absent from the original video/);
  assert.throws(() => planRoundClip({ ...reference, next: { firstObserved: anchor(49) } }), /overlaps a neighboring round/);
});

test('requests exact source PTS for video and clips an audio stream only when present', () => {
  const plan = planRoundClip(fixture());
  const args = roundClipFfmpegArgs('original file.mp4', 'round.mp4', plan, true);
  assert.deepEqual(args.slice(args.indexOf('-i'), args.indexOf('-i') + 2), ['-i', 'original file.mp4']);
  assert.equal(args[args.indexOf('-enc_time_base') + 1], '1:20');
  assert.equal(args[args.indexOf('-video_track_timescale') + 1], '20');
  assert.equal(args[args.indexOf('-fps_mode') + 1], 'passthrough');
  assert.equal(args[args.indexOf('-vf') + 1], 'trim=start_frame=20:end_frame=69,setpts=PTS-STARTPTS');
  assert.equal(args[args.indexOf('-af') + 1], 'atrim=start=2.000000000000:end=6.900000000000,asetpts=PTS-2.000000000000/TB');
  assert.equal(args.at(-1), 'round.mp4');
  const silent = roundClipFfmpegArgs('silent.mp4', 'round.mp4', plan, false);
  assert.equal(silent.includes('-af'), false);
  assert.equal(silent.includes('0:a:0'), false);
});

const git = process.env.OPEN_MAHJONG_GIT || 'git';
const gitAvailable = spawnSync(git, ['--version'], { windowsHide: true }).status === 0;

test('checks the pinned worktree before trusting the engine and detects hidden tracked edits', { skip: !gitAvailable }, async t => {
  const engine = await mkdtemp(join(tmpdir(), 'open-mahjong-engine-'));
  t.after(() => rm(engine, { recursive: true, force: true }));
  const gitInEngine = (...args) => execFileSync(git, ['-C', engine, ...args], { encoding: 'utf8', windowsHide: true }).trim();
  await writeFile(join(engine, 'cli.mjs'), 'export {};\n');
  await writeFile(join(engine, '.gitignore'), '/vision-templates.local.json\n');
  gitInEngine('init', '--quiet');
  gitInEngine('config', 'core.autocrlf', 'false');
  gitInEngine('add', 'cli.mjs', '.gitignore');
  gitInEngine('-c', 'user.name=Engine Check', '-c', 'user.email=check@example.invalid', '-c', 'commit.gpgsign=false',
    'commit', '--no-verify', '--quiet', '-m', 'Create recognition engine');
  const commit = gitInEngine('rev-parse', 'HEAD');
  const tree = gitInEngine('rev-parse', 'HEAD^{tree}');
  await writeFile(join(engine, 'vision-templates.local.json'), '{}\n');
  const before = await verifyRecognitionEngine(engine, commit, git);
  assert.equal(before.head, commit);
  assert.equal(before.tree, tree);
  assert.equal(before.trackedTreeClean, true);
  assert.match(before.trackedIndexSha256, /^[a-f0-9]{64}$/u);
  assert.equal(before.trackedStatusSha256, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.deepEqual(await verifyRecognitionEngine(engine, commit, git), before);

  await assert.rejects(verifyRecognitionEngine(engine, '0'.repeat(40), git), /HEAD mismatch/);
  const output = join(engine, 'uncreated-output');
  await assert.rejects(deliverRoundClip({ original: join(engine, 'unopened.mp4'), output,
    engine, recognitionCommit: '0'.repeat(40), git, round: 'round-1' }), /HEAD mismatch/);
  await assert.rejects(lstat(output), { code: 'ENOENT' });
  const subdirectory = join(engine, 'untracked-engine');
  await mkdir(subdirectory);
  await writeFile(join(subdirectory, 'cli.mjs'), 'export {};\n');
  await assert.rejects(verifyRecognitionEngine(subdirectory, commit, git), /root of its Git worktree/);
  await writeFile(join(engine, 'cli.mjs'), 'throw new Error("dirty tracked code");\n');
  await assert.rejects(verifyRecognitionEngine(engine, commit, git), /tracked changes/);
  gitInEngine('add', 'cli.mjs');
  await assert.rejects(verifyRecognitionEngine(engine, commit, git), /tracked changes/);
  gitInEngine('restore', '--source=HEAD', '--staged', '--worktree', 'cli.mjs');
  gitInEngine('update-index', '--assume-unchanged', 'cli.mjs');
  await writeFile(join(engine, 'cli.mjs'), 'throw new Error("dirty tracked code");\n');
  assert.equal(gitInEngine('status', '--porcelain=v1', '--untracked-files=no'), '');
  await assert.rejects(verifyRecognitionEngine(engine, commit, git), /Git may omit from worktree checks/);
});
