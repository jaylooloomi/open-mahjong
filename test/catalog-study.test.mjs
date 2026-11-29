import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { openCatalog } from '../src/phase1/catalog.mjs';
import { buildCatalogStudy } from '../scripts/catalog-study.mjs';
import { buildSnapshotDocument, emptyState } from '../src/phase1/snapshot.mjs';

const studyCli = fileURLToPath(new URL('../scripts/catalog-study.mjs', import.meta.url));
const libraryCli = fileURLToPath(new URL('../scripts/catalog-cli.mjs', import.meta.url));
const run = (module, ...args) => spawnSync(process.execPath, [module, ...args], { encoding: 'utf8', windowsHide: true });

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'open-mahjong-catalog-study-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const at = name => join(root, name);
  const video = at('來源 #1.mp4');
  const bytes = 'Synthetic source bytes for hashing and relative-link checks';
  await writeFile(video, bytes);
  const source = { kind: 'video', name: '來源 #1.mp4', sha256: createHash('sha256').update(bytes).digest('hex') };
  const start = { timeMs: 500, frameIndex: 30 };
  const played = { timeMs: 1100, frameIndex: 66 };
  const held = { timeMs: 1700, frameIndex: 102 };
  const end = { timeMs: 1900, frameIndex: 114 };
  const roundId = 'round-1';
  const bounds = [20, 30, 40, 45];
  const withMeld = emptyState();
  withMeld.seats[0].melds = [['E', 'E', 'E']];
  const document = buildSnapshotDocument({
    source,
    snapshots: [
      { sequence: 0, source: start, state: { ...emptyState(), discardAnimation: { position: 'top', tile: 'E', bounds } }, roundId },
      { sequence: 1, source: played, state: withMeld, roundId },
      { sequence: 2, source: held, state: withMeld, roundId },
      { sequence: 3, source: end, signals: { roundResult: 'win' },
        state: { ...emptyState(), settlement: { outcome: 'win', kind: 'self-draw-overlay', badgeBounds: bounds } }, roundId },
      { sequence: 4, source: { timeMs: 3500, frameIndex: 210 }, state: emptyState(), roundId: null },
    ],
    rounds: [{ id: roundId, start, end, outcome: 'win', status: 'complete', firstSnapshot: 0, lastSnapshot: 3 }],
  });
  const database = at('archive.sqlite');
  const catalog = openCatalog(database);
  let id;
  const originalText = JSON.stringify(document, null, 2) + '\n';
  let currentText;
  try {
    id = catalog.importJson(originalText);
    catalog.correct(id, { sequence: 0, path: '/discardAnimation/tile', value: 'S', reason: 'Checked original opening.' });
    currentText = catalog.exportJson(id);
  } finally {
    catalog.close();
  }

  const reveal = {
    schemaVersion: 1, source,
    rounds: [{
      roundId, outcome: 'win', startMs: 1900.01, endMs: 3500.01,
      rows: [{
        source: { timeMs: 2500, frameIndex: 150 }, through: { timeMs: 2600, frameIndex: 156 },
        reveal: { layout: 'settlement-table-v1',
          seats: [{ position: 'top', rows: [{ bounds, faces: [{ tile: 'E', bounds }, { tile: null, bounds }] }] }] },
      }],
    }],
  };
  const reveals = at('reveals.json');
  await writeFile(reveals, JSON.stringify(reveal));
  return { at, database, id, video, source, reveals, reveal, originalText, currentText };
}

test('a catalog study CLI reads the current correction or the original and links the verified video', async t => {
  const { at, database, id, video, source, reveals, originalText, currentText } = await fixture(t);
  const before = await readFile(database);
  const current = run(studyCli, database, id, video, '--output', at('review-current'), '--reveals', reveals);
  assert.equal(current.status, 0, current.stderr);
  const currentReport = JSON.parse(current.stdout);
  assert.equal(currentReport.version, 'current');
  assert.equal(currentReport.revisions, 1);
  assert.equal(currentReport.rounds, 1);

  const review = JSON.parse(await readFile(currentReport.review, 'utf8'));
  assert.deepEqual(review.source, source);
  assert.equal(review.rounds[0].opening.tile, 'S');
  assert.equal(review.rounds[0].postResultReveal.knownFaces, 1);
  assert.deepEqual(review.rounds[0].postResultReveal.seats[0].rows[0].faces.map(face => face.tile), ['E', null]);
  const practice = JSON.parse(await readFile(currentReport.practice, 'utf8'));
  assert.equal(review.profile.id, practice.profile.id);
  assert.equal(practice.sourceExercises.length, 1);
  assert.equal(practice.sourceExercises[0].answer.kind, 'pon');
  assert.deepEqual(practice.sourceExercises[0].source, { timeMs: 1100, frameIndex: 66 });
  const html = await readFile(currentReport.study, 'utf8');
  assert.match(html, /src="\.\.\/%E4%BE%86%E6%BA%90%20%231\.mp4"/);
  assert.match(html, /href="video-snapshots\.json"/);
  assert.equal(await readFile(currentReport.snapshots, 'utf8'), currentText);

  const original = run(studyCli, database, id, video, '--output', at('review-original'), '--original');
  assert.equal(original.status, 0, original.stderr);
  const originalReport = JSON.parse(original.stdout);
  assert.equal(originalReport.version, 'original');
  assert.equal(originalReport.revisions, 0);
  assert.equal(JSON.parse(await readFile(originalReport.review, 'utf8')).rounds[0].opening.tile, 'E');
  assert.equal(await readFile(originalReport.snapshots, 'utf8'), originalText);
  assert.deepEqual(await readFile(database), before);
});

test('a study rejects a mismatched video or reveal and reserves an unused output directory', async t => {
  const { at, database, id, video, reveal } = await fixture(t);
  const invalid = at('wrong.mp4');
  await writeFile(invalid, 'Different bytes');
  const output = at('untouched');
  await assert.rejects(buildCatalogStudy({ database, id, video: invalid, output }), /video SHA-256/);
  await assert.rejects(lstat(output), { code: 'ENOENT' });

  const wrongReveals = at('wrong-reveals.json');
  await writeFile(wrongReveals, JSON.stringify({ ...reveal, source: { ...reveal.source, sha256: '0'.repeat(64) } }));
  await assert.rejects(buildCatalogStudy({ database, id, video, output, reveals: wrongReveals }), /does not match the video/);
  await assert.rejects(lstat(output), { code: 'ENOENT' });

  const existing = at('existing');
  await writeFile(existing, 'Preserve this path');
  await assert.rejects(buildCatalogStudy({ database, id, video, output: existing }), /new directory/);
  assert.equal(await readFile(existing, 'utf8'), 'Preserve this path');
});

test('a reviewed result displays beside the original observation and its unmodified reveal', async t => {
  const { at, database, id, video, reveals, originalText, currentText } = await fixture(t);
  const correction = at('result-correction.json');
  const reason = '  Reviewed <result> at terminal frame  ';
  await writeFile(correction, JSON.stringify({
    kind: 'round-result', sequence: 3, path: '/settlement/outcome', value: 'draw', reason,
  }));
  const edited = run(libraryCli, database, 'correct', id, correction);
  assert.equal(edited.status, 0, edited.stderr);
  const reviewed = await buildCatalogStudy({ database, id, video, reveals, output: at('with-result-review') });
  const { rounds: [round] } = JSON.parse(await readFile(reviewed.review, 'utf8'));
  assert.equal(round.outcome, 'win');
  assert.equal(round.ending.proof, 'self-draw-overlay');
  assert.deepEqual(round.resultReview, {
    before: 'win', after: 'draw', reason: reason.trim(), sequence: 3, source: round.ending.source,
  });
  assert.equal(round.topic, 'draw');
  assert.equal(round.postResultReveal.knownFaces, 1);
  const html = await readFile(reviewed.study, 'utf8');
  assert.match(html, /人工更正為流局<\/strong> · 原片辨識為胡牌/);
  assert.match(html, /Reviewed &lt;result&gt; at terminal frame/);
  assert.match(html, /原片辨識 · 自摸畫面/);
  assert.match(html, /流局（人工更正）/);
  const before = JSON.parse(currentText);
  const after = JSON.parse(await readFile(reviewed.snapshots, 'utf8'));
  assert.deepEqual(after.snapshots, before.snapshots);
  assert.deepEqual(after.rounds, before.rounds);
  assert.deepEqual(after.revisions.slice(0, -1), before.revisions);
  const original = await buildCatalogStudy({ database, id, video, reveals, original: true, output: at('original-result') });
  assert.equal(await readFile(original.snapshots, 'utf8'), originalText);
  assert.doesNotMatch(await readFile(original.study, 'utf8'), /人工更正為流局/);
});

test('reading a catalog does not create one and catalog export cannot overwrite the archive', async t => {
  const { at, database, id } = await fixture(t);
  const absent = at('missing.sqlite');
  const failedRead = run(libraryCli, absent, 'list');
  assert.equal(failedRead.status, 1);
  await assert.rejects(lstat(absent), { code: 'ENOENT' });

  const before = await readFile(database);
  const overwrite = run(libraryCli, database, 'export', id, database);
  assert.equal(overwrite.status, 1);
  assert.match(overwrite.stderr, /EEXIST/);
  assert.deepEqual(await readFile(database), before);

  const output = at('preserved.json');
  const exported = run(libraryCli, database, 'export', id, output, '--original');
  assert.equal(exported.status, 0, exported.stderr);
  assert.equal(JSON.parse(await readFile(output, 'utf8')).snapshots[0].state.discardAnimation.tile, 'E');
});
