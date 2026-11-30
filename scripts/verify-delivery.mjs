import { isCliEntry } from '../src/shared/cli-entry.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { link, lstat, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { readSnapshotDocument } from '../src/phase1/read-snapshots.mjs';
import { reviewRevealExamples } from '../src/phase1/review-reveals.mjs';

const manifestName = 'delivery-manifest.json';
const required = [
  'delivery-report.json',
  'image-snapshots.json',
  'video-snapshots.json',
  'round-audit.json',
  'reference-report.json',
  'review.json',
  'practice.json',
  'study.html',
  'library.sqlite',
  'library-backup.sqlite',
  'library-restored.sqlite',
];
const qualityReports = {
  topMeldValidation: 'top-meld-validation.json',
  bottomKongValidation: 'bottom-kong-validation.json',
  settlementDisplayValidation: 'settlement-display-validation.json',
  topFlowerValidation: 'top-flower-validation.json',
  settlementRoleValidation: 'settlement-role-validation.json',
  rightSecondMeldValidation: 'right-second-meld-validation.json',
  leftSecondMeldValidation: 'left-second-meld-validation.json',
  sideFlowerValidation: 'side-flower-validation.json',
  settlementDeltaValidation: 'settlement-delta-validation.json',
  settlementLineItemValidation: 'settlement-line-item-validation.json',
  openingReview: 'opening-review-report.json',
  browserValidation: 'browser-validation.json',
};
const optional = ['replay-report.json', 'coverage-report.json', 'side-face-validation.json', 'post-round-reveals.json',
  ...Object.values(qualityReports)];
const sha256 = /^[a-f0-9]{64}$/u;
const applicationId = 0x4d4a5343;

async function location(path) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

async function digest(path) {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    bytes += chunk.length;
    hash.update(chunk);
  }
  return { bytes, sha256: hash.digest('hex') };
}

function digestBytes(buffer) {
  return { bytes: buffer.byteLength, sha256: createHash('sha256').update(buffer).digest('hex') };
}

function sameContent(actual, expected) {
  return actual.bytes === expected.bytes && actual.sha256 === expected.sha256;
}

async function collect(directory) {
  const files = {};
  for (const name of [...required, ...optional]) {
    const path = join(directory, name);
    const info = await location(path);
    if (!info && optional.includes(name)) continue;
    if (!info?.isFile()) throw new Error('Missing regular delivery file: ' + name);
    files[name] = await digest(path);
  }
  return files;
}

function compareManifest(manifest, files) {
  if (manifest?.schemaVersion !== 1 || !manifest.files ||
      typeof manifest.files !== 'object' || Array.isArray(manifest.files)) {
    throw new Error('Unsupported delivery manifest.');
  }
  const names = Object.keys(manifest.files);
  if (names.length !== Object.keys(files).length || names.some(name => !Object.hasOwn(files, name))) {
    throw new Error('Manifest file list differs from the expected delivery files.');
  }
  for (const [name, actual] of Object.entries(files)) {
    const expected = manifest.files[name];
    if (!Number.isSafeInteger(expected?.bytes) || !sha256.test(expected?.sha256) || !sameContent(actual, expected)) {
      throw new Error('Delivery file changed since sealing: ' + name);
    }
  }
}

async function checkReport(directory) {
  const report = JSON.parse(await readFile(join(directory, 'delivery-report.json'), 'utf8'));
  if (report.passed !== true || !Array.isArray(report.checks) ||
      !report.checks.length || report.checks.some(check => check?.passed !== true)) {
    throw new Error('The delivery report does not show a completed passing run.');
  }
  return report;
}

function checkAppliedOpeningReview(document, review) {
  if (review.source?.sha256 !== document.source.sha256 || !Array.isArray(review.corrections) || !review.corrections.length) {
    throw new Error('Reviewed openings do not match the exported video source.');
  }
  const rounds = new Map(document.rounds.map(round => [round.id, round]));
  const snapshots = new Map(document.snapshots.map(snapshot => [snapshot.sequence, snapshot]));
  const seen = new Set();
  for (const item of review.corrections) {
    const round = rounds.get(item.roundId);
    const first = snapshots.get(round?.firstSnapshot);
    if (!round?.start || seen.has(item.roundId) || round.start.frameIndex !== item.reviewedStart?.frameIndex ||
      round.start.timeMs !== item.reviewedStart?.timeMs || first?.signals?.firstDiscard !== true ||
      !isDeepStrictEqual(first.state.discardAnimation, item.reviewedDiscard)) {
      throw new Error('Exported opening does not match the reviewed frame: ' + item.roundId);
    }
    seen.add(item.roundId);
  }
}

async function snapshotSummary(directory, kind, expected, reveals, openingReview) {
  const bytes = await readFile(join(directory, kind + '-snapshots.json'));
  if (!sameContent(digestBytes(bytes), expected)) throw new Error('Snapshot file changed during verification.');
  const document = readSnapshotDocument(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (document.source.kind !== kind) throw new Error('Snapshot source has the wrong kind: ' + kind);
  const summary = { source: document.source, snapshots: document.snapshots.length, rounds: document.rounds.length };
  if (kind === 'video' && reveals) summary.revealRounds = reviewRevealExamples(document, reveals).size;
  if (kind === 'video' && openingReview) checkAppliedOpeningReview(document, openingReview);
  return summary;
}

async function checkCatalog(directory, documents, files) {
  const databases = required.filter(name => name.endsWith('.sqlite'));
  for (const name of databases) {
    for (const suffix of ['-wal', '-shm', '-journal']) {
      if (await location(join(directory, name + suffix))) {
        throw new Error('Unexpected SQLite sidecar in the delivery: ' + name + suffix);
      }
    }
  }
  const db = new DatabaseSync(join(directory, 'library-restored.sqlite'), { readOnly: true });
  try {
    if (db.prepare('PRAGMA application_id').get().application_id !== applicationId ||
        db.prepare('PRAGMA user_version').get().user_version !== 1 ||
        db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') {
      throw new Error('The restored SQLite catalog failed its header or integrity check.');
    }
    if (db.prepare('SELECT count(*) AS count FROM documents').get().count !== Object.keys(documents).length) {
      throw new Error('The restored SQLite catalog does not contain the expected document count.');
    }
    const select = db.prepare(`
      SELECT source_kind, source_name, source_sha256, CAST(original_json AS BLOB) AS original
      FROM documents WHERE id = ?
    `);
    for (const [kind, { source }] of Object.entries(documents)) {
      const expected = files[kind + '-snapshots.json'];
      const row = select.get(expected.sha256);
      if (!row || row.source_kind !== kind || row.source_name !== source.name || row.source_sha256 !== source.sha256 ||
          !sameContent(digestBytes(row.original), expected)) {
        throw new Error('Original ' + kind + ' snapshot bytes do not match the restored SQLite catalog.');
      }
    }
  } finally {
    db.close();
  }
}

async function checkBundle(directory, files, media) {
  const report = await checkReport(directory);
  for (const [key, name] of Object.entries(qualityReports)) {
    if (report[key] != null && !files[name]) throw new Error('A reported quality check is missing: ' + name);
    if (!files[name]) continue;
    const proof = JSON.parse(await readFile(join(directory, name), 'utf8'));
    if (proof.passed !== true) throw new Error('A sealed quality report failed: ' + name);
    if (key === 'browserValidation' && !['study.html', 'review.json', 'practice.json']
      .every(file => proof.checkedFiles?.[file] === files[file].sha256)) {
      throw new Error('The browser validation belongs to different study files.');
    }
  }
  const revealName = 'post-round-reveals.json';
  const reveals = files[revealName] ? JSON.parse(await readFile(join(directory, revealName), 'utf8')) : null;
  const reviewName = qualityReports.openingReview;
  const openingReview = files[reviewName] ? JSON.parse(await readFile(join(directory, reviewName), 'utf8')) : null;
  if (openingReview && report.openingReview?.reviewed !== openingReview.corrections?.length) {
    throw new Error('Reviewed opening count does not match the delivery report.');
  }
  if (reveals && (reveals.validation?.passed !== true || reveals.faceValidation?.passed !== true)) {
    throw new Error('The post-result reveal evidence did not pass validation.');
  }
  const documents = {};
  const sourceMediaChecked = [];
  for (const kind of ['image', 'video']) {
    const summary = await snapshotSummary(directory, kind, files[kind + '-snapshots.json'], reveals, openingReview);
    documents[kind] = summary;
    if (media[kind]) {
      if ((await digest(media[kind])).sha256 !== summary.source.sha256) {
        throw new Error('The original ' + kind + ' does not match the source SHA-256.');
      }
      sourceMediaChecked.push(kind);
    }
  }
  if (media.video) {
    const studyPath = join(directory, 'study.html');
    const html = await readFile(studyPath, 'utf8');
    const videoTag = /<video\b[^>]*\bid="source-video"[^>]*>/iu.exec(html)?.[0];
    const source = /\bsrc="([^"]+)"/u.exec(videoTag ?? '')?.[1];
    if (!source) throw new Error('The study page does not declare a media source.');
    const mediaUrl = new URL(source.replaceAll('&#39;', "'").replaceAll('&amp;', '&'), pathToFileURL(studyPath));
    if (mediaUrl.protocol !== 'file:' || mediaUrl.hostname !== '') {
      throw new Error('The study page media source is not a local file.');
    }
    const [linked, supplied] = await Promise.all([realpath(fileURLToPath(mediaUrl)), realpath(media.video)]);
    if (linked !== supplied && (await digest(linked)).sha256 !== documents.video.source.sha256) {
      throw new Error('The study page points to a different source video.');
    }
  }
  if (report.rounds != null && report.rounds !== documents.video.rounds) {
    throw new Error('The reported round count differs from the video snapshot document.');
  }
  if (reveals && report.postResultReveals?.roundsWithReveals !== documents.video.revealRounds) {
    throw new Error('The reported reveal count does not match the verified round evidence.');
  }
  await checkCatalog(directory, documents, files);
  return {
    files: Object.keys(files).length,
    rounds: documents.video.rounds,
    snapshots: { image: documents.image.snapshots, video: documents.video.snapshots },
    sourceMediaChecked,
  };
}

async function publishManifest(directory, manifest) {
  const staging = join(directory, '.' + manifestName + '.' + randomUUID());
  await writeFile(staging, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
  try {
    await link(staging, join(directory, manifestName));
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('A delivery manifest already exists. Use verify.');
    throw error;
  } finally {
    await rm(staging);
  }
}

export async function sealDelivery(bundle, media = {}) {
  const directory = resolve(bundle);
  const manifest = join(directory, manifestName);
  if (await location(manifest)) throw new Error('A delivery manifest already exists. Use verify.');
  const files = await collect(directory);
  const summary = await checkBundle(directory, files, media);
  await publishManifest(directory, { schemaVersion: 1, files });
  return { ...summary, manifest };
}

export async function verifyDelivery(bundle, media = {}) {
  const directory = resolve(bundle);
  const manifest = join(directory, manifestName);
  if (!(await location(manifest))?.isFile()) throw new Error('A regular delivery manifest is required.');
  const recorded = JSON.parse(await readFile(manifest, 'utf8'));
  const files = await collect(directory);
  compareManifest(recorded, files);
  return { ...await checkBundle(directory, files, media), manifest };
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { image: { type: 'string' }, video: { type: 'string' } },
  });
  const [command, bundle] = positionals;
  if (positionals.length !== 2 || !['seal', 'verify'].includes(command)) {
    throw new Error('Usage: node scripts/verify-delivery.mjs <seal|verify> <bundle-dir> [--image <source> --video <source>]');
  }
  const run = command === 'seal' ? sealDelivery : verifyDelivery;
  console.log(JSON.stringify({ passed: true, ...await run(bundle, values) }));
}

export async function runCli() {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

if (isCliEntry(import.meta.url)) await runCli();
