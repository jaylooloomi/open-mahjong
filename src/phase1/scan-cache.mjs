import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { link, lstat, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { mediaToolPath } from '../shared/media.mjs';
import { localProfileInput, visionProfileFiles } from '../shared/local-vision-profiles.mjs';
import { readSnapshotDocument } from './read-snapshots.mjs';

const exec = promisify(execFile);
const receiptName = 'scan-receipt.json';
const reportName = 'acceptance-report.json';
const scanFiles = [reportName, 'image-snapshots.json', 'video-snapshots.json'];
const relocatedProfiles = new Set(Object.values(visionProfileFiles));
const optionalProfiles = new Set([
  visionProfileFiles.sideMeldFaces, visionProfileFiles.topMeldFaces, visionProfileFiles.settlementDisplay,
  '.tmp/top-flower-profile.local.json', '.tmp/settlement-role-profile.local.json', '.tmp/right-second-meld-face-profile.json',
  '.tmp/left-second-meld-face-profile.json', '.tmp/settlement-delta-profile.local.json', '.tmp/settlement-line-item-profile.local.json',
]);
const engineFiles = [
  'scripts/acceptance.mjs', 'src/phase1/action-prompts.mjs', 'src/phase1/analyze.mjs', 'src/phase1/discard-animation.mjs', 'src/phase1/extra-result-overlays.mjs',
  'src/phase1/left-flowers.mjs', 'src/phase1/left-second-meld.mjs', 'src/phase1/right-flowers.mjs', 'src/phase1/settlement-deltas.mjs', 'src/phase1/settlement-line-items.mjs',
  'src/shared/media.mjs', 'src/shared/local-vision-profiles.mjs', 'package.json', 'src/phase1/prepare-profiles.mjs', 'src/phase1/raised-bottom-meld.mjs', 'src/phase1/read-snapshots.mjs', 'src/phase1/right-second-meld.mjs',
  'src/phase1/reviewed-result.mjs', 'src/phase1/round-screen.mjs', 'src/phase1/settlement-display.mjs', 'src/phase1/settlement-roles.mjs', 'src/phase1/side-meld-faces.mjs', 'src/phase1/side-observations.mjs',
  'src/phase1/snapshot.mjs', 'src/phase1/timeline.mjs', 'src/phase1/top-flowers.mjs', 'src/phase1/top-meld-faces.mjs', 'src/phase1/top-observations.mjs',
  'src/phase1/vision-pool.mjs', 'src/phase1/vision-worker.mjs', 'src/phase1/vision.mjs',
  visionProfileFiles.templates, ...optionalProfiles,
];
const hashPattern = /^[a-f0-9]{64}$/u;

async function inspect(path) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

async function regularFile(path) {
  const info = await inspect(path);
  if (!info?.isFile()) throw new Error('Expected a regular scan file: ' + path);
  return info;
}

async function fileDigest(path) {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    bytes += chunk.length;
    hash.update(chunk);
  }
  return { bytes, sha256: hash.digest('hex') };
}

function dataDigest(data) {
  return { bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') };
}

async function toolVersion(name) {
  const { stdout } = await exec(mediaToolPath(name), ['-version'], { timeout: 10000, windowsHide: true });
  return stdout.trim().replaceAll('\r\n', '\n');
}

async function engineIdentity() {
  const [ffmpeg, ffprobe, files] = await Promise.all([
    toolVersion('ffmpeg'),
    toolVersion('ffprobe'),
    Promise.all(engineFiles.map(async file => {
      // Keep a profile's logical name in the digest, whichever of its two locations is used.
      const location = relocatedProfiles.has(file) ? localProfileInput(file) : new URL('../../' + file, import.meta.url);
      const info = await inspect(location);
      if (!info && optionalProfiles.has(file)) return [file, null];
      if (!info?.isFile()) throw new Error('Missing regular recognition-engine file: ' + file);
      return [file, (await fileDigest(location)).sha256];
    })),
  ]);
  const runtime = [process.version, process.versions.v8, process.platform, process.arch, ffmpeg, ffprobe];
  return dataDigest(Buffer.from(JSON.stringify({ runtime, files }))).sha256;
}

export async function buildScanIdentity({ image, video }) {
  const [imageBytes, videoBytes, engine] = await Promise.all([fileDigest(image), fileDigest(video), engineIdentity()]);
  return { schemaVersion: 1, sources: { image: imageBytes.sha256, video: videoBytes.sha256 }, engine };
}

function validIdentity(identity) {
  return identity?.schemaVersion === 1 && [identity.sources?.image, identity.sources?.video, identity.engine]
    .every(value => typeof value === 'string' && hashPattern.test(value));
}

function sameIdentity(actual, expected) {
  return validIdentity(actual) && actual.engine === expected.engine &&
    actual.sources.image === expected.sources.image && actual.sources.video === expected.sources.video;
}

function validatedFrameCount(report) {
  const coverageChecks = Array.isArray(report?.checks)
    ? report.checks.filter(check => check?.name === 'Source-frame coverage') : [];
  const full = report?.sources?.video;
  const count = full?.media?.frameCount;
  if (coverageChecks.length !== 1 || coverageChecks[0].passed !== true ||
      !Number.isSafeInteger(count) || count <= 0 || full.coverage?.framesAnalyzed !== count ||
      full.coverage.sampleIntervalMs !== 0 || full.coverage.startMs !== 0 || full.coverage.endMs !== null ||
      full.first?.frameIndex !== 0 || full.last?.frameIndex !== count - 1) {
    throw new Error('A complete verified source-frame scan is required for reuse.');
  }
  return count;
}

async function readRegular(path) {
  await regularFile(path);
  return await readFile(path);
}

async function checkExport(scanDir, kind, identity, frames) {
  const bytes = await readRegular(join(scanDir, kind + '-snapshots.json'));
  const document = readSnapshotDocument(bytes.toString('utf8'));
  if (document.source.kind !== kind || document.source.sha256 !== identity.sources[kind]) {
    throw new Error('The raw scan has a mismatched ' + kind + ' source.');
  }
  if (kind === 'video' && (document.snapshots[0].source.frameIndex !== 0 ||
      document.snapshots.at(-1).source.frameIndex !== frames - 1)) {
    throw new Error('The raw video export does not include both source endpoints.');
  }
  return dataDigest(bytes);
}

async function publish(scanDir, value) {
  const target = join(scanDir, receiptName);
  const staged = join(scanDir, '.' + receiptName + '.' + randomUUID());
  await writeFile(staged, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
  try {
    await link(staged, target);
  } finally {
    await rm(staged);
  }
  return target;
}

export async function writeScanReceipt(scanDir, identity) {
  const directory = resolve(scanDir);
  if (!validIdentity(identity)) throw new Error('Invalid raw scan identity.');
  if (!(await inspect(directory))?.isDirectory()) throw new Error('Expected a regular raw scan directory.');
  if (await inspect(join(directory, receiptName))) throw new Error('A raw scan receipt already exists.');
  const bytes = await readRegular(join(directory, reportName));
  const frames = validatedFrameCount(JSON.parse(bytes));
  const files = { [reportName]: dataDigest(bytes) };
  for (const kind of ['image', 'video']) {
    files[kind + '-snapshots.json'] = await checkExport(directory, kind, identity, frames);
  }
  return await publish(directory, { schemaVersion: 1, identity, frames, files });
}

async function checkCandidate(scanDir, identity) {
  const receipt = JSON.parse(await readRegular(join(scanDir, receiptName)));
  if (receipt?.schemaVersion !== 1 || !sameIdentity(receipt.identity, identity) ||
      !Number.isSafeInteger(receipt.frames) || receipt.frames < 1 || !receipt.files ||
      Object.keys(receipt.files).length !== scanFiles.length) return false;
  for (const name of scanFiles) {
    const expected = receipt.files[name];
    const path = join(scanDir, name);
    const info = await regularFile(path);
    if (!Number.isSafeInteger(expected?.bytes) || !hashPattern.test(expected?.sha256) ||
        expected.bytes !== info.size || expected.bytes < 1) return false;
    const actual = await fileDigest(path);
    if (actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256) return false;
  }
  const report = JSON.parse(await readRegular(join(scanDir, reportName)));
  return validatedFrameCount(report) === receipt.frames;
}

export async function requireVerifiedScan(scanDir, identity) {
  const directory = resolve(scanDir);
  if (!validIdentity(identity)) throw new Error('Invalid raw scan identity.');
  let valid = false;
  try {
    valid = Boolean((await inspect(directory))?.isDirectory()) && await checkCandidate(directory, identity);
  } catch (error) {
    throw new Error('The requested scan has no usable verification receipt: ' + directory, { cause: error });
  }
  if (!valid) throw new Error('The requested scan does not match the source, recognition environment or recorded file hashes: ' + directory);
  return directory;
}

export async function findCachedScan(outputParent, identity) {
  const parent = resolve(outputParent);
  if (!validIdentity(identity)) throw new Error('Invalid raw scan identity.');
  if (!(await inspect(parent))?.isDirectory()) return null;
  const candidates = [];
  for (const item of await readdir(parent, { withFileTypes: true })) {
    if (!item.isDirectory() || !/^study-[\da-z]+$/iu.test(item.name)) continue;
    const directory = join(parent, item.name, 'scan');
    try {
      if (!(await inspect(directory))?.isDirectory()) continue;
      const receipt = await regularFile(join(directory, receiptName));
      candidates.push({ directory, modified: receipt.mtimeMs });
    } catch {
      // Incomplete, unavailable, or linked output is not a reusable scan.
    }
  }
  candidates.sort((a, b) => b.modified - a.modified || b.directory.localeCompare(a.directory));
  for (const { directory } of candidates) {
    try {
      if (await checkCandidate(directory, identity)) return directory;
    } catch {
      // A rejected cache entry does not prevent falling back to a fresh scan.
    }
  }
  return null;
}
