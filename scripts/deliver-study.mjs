import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { auditRounds } from './audit-rounds.mjs';
import { openCatalog, restoreCatalog } from '../src/phase1/catalog.mjs';
import { measureCoverage } from './coverage-report.mjs';
import { checkCorrectionRoundTrip } from '../src/phase1/correction-check.mjs';
import { evaluateReferences } from './evaluate-references.mjs';
import { probeMedia } from '../src/shared/media.mjs';
import { localProfileInput, visionProfileFiles } from '../src/shared/local-vision-profiles.mjs';
import { selectLocalMedia } from '../src/shared/local-media.mjs';
import { prepareLocalProfiles } from '../src/phase1/prepare-profiles.mjs';
import { SIDE_MELD_SOURCE_SHA256 } from '../src/phase1/side-meld-faces.mjs';
import { readSnapshotDocument } from '../src/phase1/read-snapshots.mjs';
import { buildScanIdentity, findCachedScan, requireVerifiedScan, writeScanReceipt } from '../src/phase1/scan-cache.mjs';
import { buildStudyPractice, buildTeachingReview } from './teach.mjs';

const { values } = parseArgs({ options: {
  image: { type: 'string' }, video: { type: 'string' }, 'scan-dir': { type: 'string' },
  references: { type: 'string', default: fileURLToPath(new URL('../fixtures/phase-one-references.json', import.meta.url)) },
  output: { type: 'string', default: 'output/deliveries' }, fresh: { type: 'boolean' }, help: { type: 'boolean' },
  'browser-check': { type: 'boolean' }, browser: { type: 'string' },
} });

function runNode(args, label, cwd = process.cwd()) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { stdio: 'inherit', windowsHide: true, cwd });
    child.once('error', reject);
    child.once('exit', (code, signal) => signal ? reject(new Error(label + ' terminated with ' + signal)) : resolve(code));
  });
}

function launch(script, args) {
  const file = fileURLToPath(new URL('./' + script, import.meta.url));
  return runNode([file, ...args], script);
}

async function hash(path) {
  const digest = createHash('sha256');
  for await (const piece of createReadStream(path)) digest.update(piece);
  return digest.digest('hex');
}

async function main() {
  if (values.help) {
    console.log('Usage: node scripts/deliver-study.mjs [--image <source image>] [--video <source video>] [--scan-dir <verified scan> | --fresh] [--output <directory>] [--browser-check] [--browser <executable>]');
    console.log('With one image and one video in doc, the source paths are optional.');
    return;
  }
  Object.assign(values, await selectLocalMedia(values));
  assert(!(values.fresh && values['scan-dir']), 'Choose either --fresh or --scan-dir.');
  const parent = resolve(values.output);
  await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(join(parent, 'study-'));
  const name = file => join(directory, file);
  const report = { checks: [], scan: null, integrityReceipt: 'execution-status.json',
    scope: 'Content checks. Field and boundary references use labeled windows. The round audit checks all exported evidence.' };

  async function save(file, data, indent = 2) {
    const path = name(file);
    await writeFile(path, JSON.stringify(data, null, indent) + '\n');
    return path;
  }
  async function step(label, action) {
    console.log(label);
    try {
      const value = await action();
      report.checks.push({ label, passed: true });
      return value;
    } catch (error) {
      report.checks.push({ label, passed: false, error: error.message });
      throw error;
    }
  }

  try {
    let scanDir = name('scan');
    let reuse = null;
    let identity;
    await step('Prepare source and recognition identity', async () => {
      report.profiles = await prepareLocalProfiles(values.video);
      identity = await buildScanIdentity(values);
      if (values['scan-dir']) {
        scanDir = await requireVerifiedScan(values['scan-dir'], identity);
        reuse = 'requested';
      } else if (!values.fresh) {
        const cached = await findCachedScan(parent, identity);
        if (cached) {
          scanDir = cached;
          reuse = 'cache';
        }
      }
    });
    if (reuse) {
      await step('Automated unit and contract tests', async () => {
        assert.equal(await runNode(['--test', 'test/**/*.test.mjs'], 'Tests', fileURLToPath(new URL('../', import.meta.url))), 0,
          'Automated checks did not pass.');
      });
    }
    const docs = await step('Full source scan and source identity', async () => {
      if (!reuse) {
        const status = await launch('acceptance.mjs', [
          '--image', values.image, '--video', values.video, '--references', values.references, '--output', scanDir,
        ]);
        assert(status === 0 || status === 1, 'Full source scan could not run.');
      }
      const scan = JSON.parse(await readFile(join(scanDir, 'acceptance-report.json'), 'utf8'));
      if (!reuse) {
        assert(scan.checks.some(check => check.name === 'Automated unit and contract tests' && check.passed),
          'Automated checks did not pass.');
      }
      assert(scan.checks.some(check => check.name === 'Source-frame coverage' && check.passed),
        'A complete source-frame scan is required.');
      const video = readSnapshotDocument(await readFile(join(scanDir, 'video-snapshots.json'), 'utf8'));
      const media = await probeMedia(values.video);
      assert.equal(video.source.sha256, await hash(values.video), 'Video source hash does not match the scan.');
      assert.equal(scan.sources.video.coverage.framesAnalyzed, media.frameCount, 'Video frame count does not match the scan.');
      assert.equal(video.snapshots[0].source.frameIndex, 0, 'Export omits the first source frame.');
      assert.equal(video.snapshots.at(-1).source.frameIndex + 1, media.frameCount, 'Export omits the last source frame.');
      report.scan = { sourceFrames: media.frameCount, sampled: false, reusedScan: Boolean(reuse), reuse };
      const image = readSnapshotDocument(await readFile(join(scanDir, 'image-snapshots.json'), 'utf8'));
      assert.equal(image.source.sha256, await hash(values.image), 'Image source hash does not match the scan.');
      if (!reuse) {
        assert.deepEqual(await buildScanIdentity(values), identity,
          'Source or recognition files changed during the full scan.');
        await writeScanReceipt(scanDir, identity);
      }
      return { video, image };
    });

    if (reuse) {
      await step('Refresh source screenshot with local recognition settings', async () => {
        const { analyze } = await import('../src/phase1/analyze.mjs');
        const { document } = await analyze(values.image, { kind: 'image' });
        docs.image = document;
      });
    }
    await step('Synthetic correction preserves original evidence', () => {
      report.correction = checkCorrectionRoundTrip(docs.image).proof;
    });
    if (docs.video.source.sha256 === SIDE_MELD_SOURCE_SHA256) {
      await step('Side meld faces: independent source holdout', async () => {
        const { verifySideFaces } = await import('./verify-side-faces.mjs');
        const validated = await verifySideFaces(values.video);
        await save('side-face-validation.json', validated);
        report.sideFaceValidation = { ...validated.counts, passed: validated.passed };
        assert(validated.passed, 'Independent side-face checks failed.');
      });
    }
    const reference = JSON.parse(await readFile(values.references, 'utf8'));
    let audit = auditRounds(docs.video);
    let semantic = evaluateReferences(docs, reference);
    const needsReplay = () => !semantic.passed || Object.values(audit.needsReview).some(entries => entries.length);
    if (needsReplay() || audit.rounds.some(round => round.outcomeEvidence === 'winner-badge')) {
      await step('Revisit exact source frames where the export needs review', async () => {
        const { refineVideo } = await import('./refine-video.mjs');
        const extraWindows = semantic.observations.filter(row => row.status !== 'correct' && row.reference.input === 'video')
          .map(({ reference }) => ({ startMs: reference.fromMs - 750, endMs: reference.toMs + 750 }));
        const replay = await refineVideo(docs.video, values.video, { extraWindows });
        docs.video = replay.document;
        report.replayedFrames = replay.report.replayedFrames;
        await save('replay-report.json', replay.report);
        audit = auditRounds(docs.video);
        semantic = evaluateReferences(docs, reference);
      });
    }

    const openingReview = JSON.parse(await readFile(new URL('../fixtures/reviewed-openings.json', import.meta.url), 'utf8'));
    if (openingReview.sourceSha256 === docs.video.source.sha256) {
      await step('Apply source-verified opening review while retaining the raw scan', async () => {
        const { applyOpeningReview } = await import('../src/phase1/review-openings.mjs');
        const reviewed = await applyOpeningReview(docs.video, values.video, openingReview);
        docs.video = reviewed.document;
        await save('opening-review-report.json', { ...reviewed.report, originalScan: scanDir });
        report.openingReview = { passed: true, reviewed: reviewed.report.corrections.length };
        audit = auditRounds(docs.video);
        semantic = evaluateReferences(docs, reference);
      });
    }

    if (docs.video.source.sha256 === SIDE_MELD_SOURCE_SHA256) {
      await step('Top meld faces: independent holdout and snapshot handoff', async () => {
        const { readTopMeldFixture } = await import('./build-top-meld-profile.mjs');
        const { verifyTopMeldHandoff, verifyTopMelds } = await import('./verify-top-melds.mjs');
        const fixture = await readTopMeldFixture();
        const profile = JSON.parse(await readFile(localProfileInput(visionProfileFiles.topMeldFaces), 'utf8'));
        const referenceImage = docs.image.source.sha256 === fixture.screenshot.sha256 ? docs.image : undefined;
        const holdout = await verifyTopMelds(values.video, { profile });
        const handoff = await verifyTopMeldHandoff(docs.video, referenceImage);
        const passed = holdout.passed && handoff.passed;
        await save('top-meld-validation.json', { passed, holdout, handoff });
        report.topMeldValidation = { passed, holdout: holdout.counts, matchingAnchors: handoff.matchingAnchors,
          screenshot: handoff.displayQuality?.counts ?? null };
        assert(passed, 'Independent top meld and exported snapshot checks failed.');
      });
      await step('Raised bottom tiles: independent holdout and snapshot handoff', async () => {
        const { recognizeFrame } = await import('../src/phase1/vision.mjs');
        const { verifyBottomKongs } = await import('../src/phase1/verify-bottom-kongs.mjs');
        const checked = await verifyBottomKongs(values.video, recognizeFrame, docs.video);
        await save('bottom-kong-validation.json', checked);
        report.bottomKongValidation = { passed: checked.passed, holdout: checked.holdout.rows.length,
          negatives: checked.negativeControls.rows.length, snapshotHandoff: checked.emittedSnapshotsChecked };
        assert(checked.passed && checked.emittedSnapshotsChecked, 'Independent raised meld and exported snapshot checks failed.');
      });
      await step('Displayed settlement values: independent holdout and snapshot handoff', async () => {
        const { verifySettlementDisplays } = await import('./verify-settlement-display.mjs');
        const checked = await verifySettlementDisplays(values.video, docs.video);
        await save('settlement-display-validation.json', checked);
        report.settlementDisplayValidation = { passed: checked.passed, holdout: checked.counts, exported: checked.exported.counts };
        assert(checked.passed, 'Independent settlement display and exported snapshot checks failed.');
      });
      await step('Top flowers: independent holdout and snapshot handoff', async () => {
        const { verifyTopFlowers } = await import('./verify-top-flowers.mjs');
        const checked = await verifyTopFlowers(values.video, docs.video);
        await save('top-flower-validation.json', checked);
        report.topFlowerValidation = { passed: checked.passed, holdout: checked.counts, exported: checked.exported.counts };
        assert(checked.passed, 'Independent top flower and exported snapshot checks failed.');
      });
      await step('Explicit settlement seat badges: independent holdout and snapshot handoff', async () => {
        const { settlementRoleProfileUrl } = await import('../src/phase1/settlement-roles.mjs');
        const { verifySettlementRoles } = await import('./verify-settlement-roles.mjs');
        const profile = JSON.parse(await readFile(settlementRoleProfileUrl, 'utf8'));
        const checked = await verifySettlementRoles(values.video, { profile, document: docs.video });
        await save('settlement-role-validation.json', checked);
        report.settlementRoleValidation = { passed: checked.passed, holdout: checked.counts, exported: checked.emitted.counts };
        assert(checked.passed, 'Independent settlement badge and exported snapshot checks failed.');
      });
      await step('Right second meld faces: independent holdout and snapshot handoff', async () => {
        const { verifyRightSecondMeld } = await import('./verify-right-second-meld.mjs');
        const checked = await verifyRightSecondMeld(values.video, docs.video);
        await save('right-second-meld-validation.json', checked);
        report.rightSecondMeldValidation = { passed: checked.passed, labeled: checked.distinctEventLabeledSlots,
          correct: checked.correct, wrong: checked.wrong, exported: checked.snapshotsPassed };
        assert(checked.passed && checked.snapshotsPassed, 'Independent right second meld and exported snapshot checks failed.');
      });
      await step('Left second meld faces: independent holdout and snapshot handoff', async () => {
        const { verifyLeftSecondMeld } = await import('./verify-left-second-meld.mjs');
        const checked = await verifyLeftSecondMeld(values.video, docs.video);
        await save('left-second-meld-validation.json', checked);
        report.leftSecondMeldValidation = { passed: checked.passed, labeled: checked.distinctEventLabeledSlots,
          correct: checked.correct, wrong: checked.wrong, exported: checked.snapshotsPassed };
        assert(checked.passed && checked.snapshotsPassed, 'Independent left second meld and exported snapshot checks failed.');
      });
      await step('Side flowers: independent holdouts and snapshot handoff', async () => {
        const { verifyLeftFlowers } = await import('./verify-left-flowers.mjs');
        const { verifyRightFlowers } = await import('./verify-right-flowers.mjs');
        const left = await verifyLeftFlowers(values.video, docs.video);
        const right = await verifyRightFlowers(values.video, docs.video);
        const passed = left.passed && right.passed;
        await save('side-flower-validation.json', { passed, left, right });
        report.sideFlowerValidation = { passed, left: left.exported.counts, right: right.exported.counts };
        assert(passed, 'Independent side flower and exported snapshot checks failed.');
      });
      await step('Displayed signed seat deltas: independent holdout and snapshot handoff', async () => {
        const { settlementDeltaProfileUrl } = await import('../src/phase1/settlement-deltas.mjs');
        const { verifySettlementDeltas } = await import('./verify-settlement-deltas.mjs');
        const profile = JSON.parse(await readFile(settlementDeltaProfileUrl, 'utf8'));
        const checked = await verifySettlementDeltas(values.video, { profile, document: docs.video });
        await save('settlement-delta-validation.json', checked);
        report.settlementDeltaValidation = { passed: checked.passed, holdout: checked.counts, exported: checked.emitted.counts };
        assert(checked.passed, 'Independent signed delta and exported snapshot checks failed.');
      });
      await step('Printed settlement lines: independent holdout and snapshot handoff', async () => {
        const { settlementLineItemProfileUrl } = await import('../src/phase1/settlement-line-items.mjs');
        const { verifySettlementLineItems } = await import('./verify-settlement-line-items.mjs');
        const profile = JSON.parse(await readFile(settlementLineItemProfileUrl, 'utf8'));
        const checked = await verifySettlementLineItems(values.video, { profile, document: docs.video });
        await save('settlement-line-item-validation.json', checked);
        report.settlementLineItemValidation = { passed: checked.passed, holdout: checked.counts, exported: checked.emitted.counts };
        assert(checked.passed, 'Independent settlement line and exported snapshot checks failed.');
      });
    }

    const savedImage = await save('image-snapshots.json', docs.image);
    const savedVideo = await save('video-snapshots.json', docs.video, 0);
    await save('round-audit.json', audit);
    await save('coverage-report.json', measureCoverage(docs.video));
    await save('reference-report.json', semantic);

    await step('Catalog import, independent backup and restore', async () => {
      const original = await readFile(savedVideo, 'utf8');
      const catalog = openCatalog(name('library.sqlite'));
      let id;
      try {
        id = catalog.importJson(original);
        catalog.importJson(await readFile(savedImage, 'utf8'));
        await catalog.backupTo(name('library-backup.sqlite'));
      } finally {
        catalog.close();
      }
      const restoredPath = await restoreCatalog(name('library-backup.sqlite'), name('library-restored.sqlite'));
      const restored = openCatalog(restoredPath);
      try {
        const restoredHash = createHash('sha256').update(restored.exportJson(id, { original: true })).digest('hex');
        assert.equal(restoredHash, await hash(savedVideo), 'Restored video export differs from the original.');
        assert.equal(restored.list().length, 2, 'Restored catalog does not have both imported documents.');
      } finally {
        restored.close();
      }
    });

    let revealPath;
    if (docs.video.source.sha256 === SIDE_MELD_SOURCE_SHA256) {
      revealPath = await step('Read face-up information after confirmed results', async () => {
        const profile = localProfileInput(visionProfileFiles.revealedFaces);
        try {
          await access(profile);
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
          assert.equal(await launch('build-revealed-face-profile.mjs', [values.video]), 0,
            'Could not build the local reveal profile.');
        }
        const { observeRevealedHands } = await import('../src/phase1/revealed-rows.mjs');
        const { replayReveals } = await import('./post-round-replay.mjs');
        const { verifyRevealFaces, verifyRevealWindows } = await import('../src/phase1/verify-reveal-windows.mjs');
        let reviewedRounds = 0;
        const revealed = await replayReveals(docs.video, values.video, observeRevealedHands, {
          onRound: () => {
            reviewedRounds++;
            if (reviewedRounds % 5 === 0) console.log('Replayed ' + reviewedRounds + ' post-result windows.');
          },
        });
        revealed.validation = await verifyRevealWindows(revealed);
        revealed.faceValidation = await verifyRevealFaces(values.video, observeRevealedHands);
        report.postResultReveals = {
          reviewedFrames: revealed.reviewedFrames,
          roundsWithReveals: revealed.rounds.filter(round => round.rows.length > 0).length,
          positiveChecks: revealed.validation.geometry.filter(row => row.passed).length,
          negativeChecks: revealed.validation.negatives.filter(row => row.passed).length,
          labeledFaces: revealed.faceValidation.labeled,
          correctlyLabeledFaces: revealed.faceValidation.correct,
          unknownFaces: revealed.faceValidation.unknown,
          wrongFaces: revealed.faceValidation.wrong,
          winHoldout: revealed.faceValidation.winHoldout,
        };
        const saved = await save('post-round-reveals.json', revealed);
        assert(revealed.validation.passed && revealed.faceValidation.passed, 'One or more source reveal checks failed.');
        return saved;
      });
    }

    const { study, review } = await step('Independent Phase 2 read and offline study page', async () => {
      const reveals = revealPath ? JSON.parse(await readFile(revealPath, 'utf8')) : null;
      const review = buildTeachingReview(await readFile(savedVideo, 'utf8'), { reveals });
      const practice = buildStudyPractice(review);
      const reviewPath = await save('review.json', review);
      const practicePath = await save('practice.json', practice);
      const study = name('study.html');
      const status = await launch('render-study.mjs', [
        '--review', reviewPath, '--practice', practicePath, '--video', values.video,
        '--snapshots', savedVideo, '--output', study,
      ]);
      assert.equal(status, 0, 'Offline study page could not be built.');
      return { study, review };
    });
    if (values['browser-check'] || values.browser) {
      await step('Play offline source and check study navigation and practice in the browser', async () => {
        const { verifyStudyBrowser } = await import('./verify-study-browser.mjs');
        const proof = await verifyStudyBrowser(directory, { browser: values.browser, output: name('browser-validation.json') });
        report.browserValidation = { passed: proof.passed, rounds: proof.rounds,
          locators: proof.locators.length, exercises: proof.exercises, sourceExercises: proof.sourceExercises };
      });
    }
    report.rounds = review.rounds.length;
    report.referenceMatches = semantic.observations.filter(row => row.status === 'correct').length;
    report.referenceBoundaryMatches = semantic.boundaries.filter(row => row.matchedRound).length;
    report.endsConfirmedAtSettlement = audit.rounds.filter(round => round.outcomeEvidence === 'winner-badge').length;
    report.needsReview = Object.fromEntries(Object.entries(audit.needsReview).map(([key, rows]) => [key, rows.length]));
    report.study = study;
    report.checks.push({ label: 'Reference matches and full round inventory', passed: !needsReplay() });
  } catch (error) {
    report.error = error.message;
    if (!report.checks.length || report.checks.at(-1).passed) {
      report.checks.push({ label: 'Delivery', passed: false, error: error.message });
    }
  }

  report.passed = report.checks.length > 0 && report.checks.every(item => item.passed);
  console.log(await save('delivery-report.json', report));
  const status = { schemaVersion: 1, passed: false, contentReport: 'delivery-report.json', manifest: null };
  try {
    assert(report.passed, report.error ?? 'One or more delivery content checks failed.');
    const media = ['--image', values.image, '--video', values.video];
    assert.equal(await launch('verify-delivery.mjs', ['seal', directory, ...media]), 0,
      'Delivery integrity manifest was not created.');
    assert.equal(await launch('verify-delivery.mjs', ['verify', directory, ...media]), 0,
      'The sealed delivery did not pass independent verification.');
    const file = 'delivery-manifest.json';
    status.manifest = { file, sha256: await hash(name(file)) };
    status.verifiedSources = ['image', 'video'];
    status.passed = true;
  } catch (error) {
    status.error = error.message;
    console.error(error.message);
    process.exitCode = 1;
  }
  console.log(await save('execution-status.json', status));
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
