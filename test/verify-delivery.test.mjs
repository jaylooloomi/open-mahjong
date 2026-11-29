import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openCatalog, restoreCatalog } from '../src/phase1/catalog.mjs';
import { buildSnapshotDocument, emptyState } from '../src/phase1/snapshot.mjs';
import { sealDelivery, verifyDelivery } from '../scripts/verify-delivery.mjs';

test('seals passing delivery files and detects changed bytes, source mismatches and unsafe manifest entries', async t => {
  const root = await mkdtemp(join(tmpdir(), 'open-mahjong-verifier-test-'));
  const file = name => join(root, name);
  t.after(async () => {
    for (const name of await readdir(root)) await rm(file(name));
    await rmdir(root);
  });
  const media = {};
  const originals = {};
  for (const kind of ['image', 'video']) {
    const name = kind === 'image' ? '範例.png' : '範例.mp4';
    const payload = Buffer.from('Local ' + kind + ' fixture', 'utf8');
    media[kind] = file(name);
    await writeFile(media[kind], payload);
    originals[kind] = JSON.stringify(buildSnapshotDocument({
      source: { kind, name, sha256: createHash('sha256').update(payload).digest('hex') },
      snapshots: [{ sequence: 0, source: { timeMs: 0, frameIndex: 0 }, state: emptyState(), roundId: null }],
    }), null, 2) + '\n';
    await writeFile(file(kind + '-snapshots.json'), originals[kind]);
  }
  for (const name of ['round-audit', 'reference-report', 'review', 'practice', 'replay-report', 'coverage-report']) {
    await writeFile(file(name + '.json'), '{}\n');
  }
  const studyHtml = '<video id="source-video" src="' + encodeURIComponent('範例.mp4') + '"></video>\n';
  await writeFile(file('study.html'), studyHtml);
  const report = file('delivery-report.json');
  await writeFile(report, '{"passed":false,"checks":[{"passed":false}]}\n');
  const catalog = openCatalog(file('library.sqlite'));
  try {
    catalog.importJson(originals.image);
    catalog.importJson(originals.video);
    await catalog.backupTo(file('library-backup.sqlite'));
  } finally {
    catalog.close();
  }
  await restoreCatalog(file('library-backup.sqlite'), file('library-restored.sqlite'));

  await assert.rejects(sealDelivery(root, media), /completed passing run/);
  await writeFile(report, '{"passed":true,"checks":[{"passed":true}],"rounds":0,"topMeldValidation":{"passed":true}}\n');
  const sourceQuality = file('top-meld-validation.json');
  await assert.rejects(sealDelivery(root, media), /reported quality check is missing: top-meld-validation/);
  await writeFile(sourceQuality, '{"passed":false}\n');
  await assert.rejects(sealDelivery(root, media), /sealed quality report failed: top-meld-validation/);
  await writeFile(sourceQuality, '{"passed":true}\n');
  await writeFile(file('video-snapshots.json'), originals.video + ' ');
  await assert.rejects(sealDelivery(root, media), /Original video snapshot bytes/);
  await writeFile(file('video-snapshots.json'), originals.video);

  await writeFile(file('study.html'), '<video id="source-video" src="' +
    encodeURIComponent('範例.png') + '"></video>');
  await assert.rejects(sealDelivery(root, media), /points to a different source video/);
  await writeFile(file('study.html'), studyHtml);

  const browserProof = file('browser-validation.json');
  await writeFile(browserProof, '{"passed":true,"checkedFiles":{}}\n');
  await assert.rejects(sealDelivery(root, media), /different study files/);
  const checkedFiles = {};
  for (const name of ['study.html', 'review.json', 'practice.json']) {
    checkedFiles[name] = createHash('sha256').update(await readFile(file(name))).digest('hex');
  }
  await writeFile(browserProof, JSON.stringify({ passed: true, checkedFiles }));

  const summary = await sealDelivery(root, media);
  assert.equal(summary.files, 15);
  assert.deepEqual(summary.snapshots, { image: 1, video: 1 });
  assert.deepEqual(summary.sourceMediaChecked, ['image', 'video']);
  const manifestText = await readFile(summary.manifest, 'utf8');
  assert.equal(JSON.parse(manifestText).schemaVersion, 1);
  await assert.rejects(sealDelivery(root), /manifest already exists/);
  assert.equal(await readFile(summary.manifest, 'utf8'), manifestText);
  assert.deepEqual(await verifyDelivery(root, media), summary);
  await assert.rejects(verifyDelivery(root, { video: media.image }), /original video does not match/);
  await writeFile(file('study.html'), '<p>Other</p>\n');
  await assert.rejects(verifyDelivery(root), /changed since sealing: study\.html/);
  await writeFile(file('study.html'), studyHtml);

  const manifest = JSON.parse(manifestText);
  manifest.files['../outside.json'] = manifest.files['study.html'];
  await writeFile(summary.manifest, JSON.stringify(manifest));
  await assert.rejects(verifyDelivery(root), /Manifest file list differs/);
});
