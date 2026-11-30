import { isCliEntry } from '../src/shared/cli-entry.mjs';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { link, lstat, mkdir, mkdtemp, readFile, realpath, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { openCatalog } from '../src/phase1/catalog.mjs';
import { buildStudyPractice, buildTeachingReview } from './teach.mjs';

const run = promisify(execFile);
const renderer = fileURLToPath(new URL('./render-study.mjs', import.meta.url));
const files = ['review.json', 'practice.json', 'video-snapshots.json', 'study.html'];

async function requireNewOutput(path) {
  try {
    await lstat(path);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  throw new Error('Study bundle output must be a new directory.');
}

function readCatalogVideo(database, id, original) {
  const catalog = openCatalog(database, { readOnly: true });
  try {
    const json = catalog.exportJson(id, { original });
    const document = JSON.parse(json);
    if (document.source.kind !== 'video' || document.rounds.length === 0) {
      throw new Error('Select a video catalog entry with at least one recorded round.');
    }
    return { document, json };
  } finally {
    catalog.close();
  }
}

async function verifiedVideo(path, expectedHash) {
  const real = await realpath(path);
  if (!(await stat(real)).isFile()) throw new Error('The study requires a local video file.');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(real)) hash.update(chunk);
  if (hash.digest('hex') !== expectedHash) throw new Error('The video SHA-256 does not match the catalog entry.');
  return real;
}

async function removeFile(file) {
  try {
    await unlink(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

async function publish(staged, target) {
  // Reserve the name without replacing a file, link, or existing bundle.
  await mkdir(target);
  const published = [];
  try {
    for (const file of files) {
      await link(join(staged, file), join(target, file));
      published.push(file);
    }
  } catch (error) {
    for (const file of published) await removeFile(join(target, file));
    await rmdir(target);
    throw error;
  }
}

export async function buildCatalogStudy({ database, id, video, output, original = false, reveals }) {
  if (!database || !id || !video || !output) {
    throw new Error('Catalog study requires a database, entry ID, original video and new output directory.');
  }

  const target = resolve(output);
  await requireNewOutput(target);
  const { document, json } = readCatalogVideo(database, id, original);
  const localVideo = await verifiedVideo(video, document.source.sha256);
  const supplement = reveals ? JSON.parse(await readFile(reveals, 'utf8')) : undefined;
  if (reveals && (supplement == null || typeof supplement !== 'object')) {
    throw new Error('The reveal file must contain a face-up reveal supplement.');
  }
  const review = buildTeachingReview(document, { reveals: supplement });
  const practice = buildStudyPractice(review);

  const parent = dirname(target);
  await mkdir(parent, { recursive: true });
  const staged = await mkdtemp(join(parent, '.open-mahjong-study-'));
  try {
    const [reviewFile, practiceFile, snapshotsFile, html] = files.map(file => join(staged, file));
    const written = await Promise.allSettled([
      writeFile(reviewFile, JSON.stringify(review, null, 2) + '\n', { flag: 'wx' }),
      writeFile(practiceFile, JSON.stringify(practice, null, 2) + '\n', { flag: 'wx' }),
      writeFile(snapshotsFile, json, { flag: 'wx' }),
    ]);
    for (const result of written) if (result.status === 'rejected') throw result.reason;
    try {
      await run(process.execPath, [
        renderer, '--review', reviewFile, '--practice', practiceFile,
        '--video', localVideo, '--snapshots', snapshotsFile, '--output', html,
      ], { windowsHide: true });
    } catch (error) {
      throw new Error(error.stderr?.trim() || 'Could not render the local study page.', { cause: error });
    }
    // The staging and destination directories are siblings. The media URL
    // produced in the staged page keeps the same path after publication.
    await publish(staged, target);
  } finally {
    for (const file of files) await removeFile(join(staged, file));
    await rmdir(staged);
  }
  return {
    id,
    version: original ? 'original' : 'current',
    revisions: document.revisions.length,
    source: document.source,
    rounds: review.rounds.length,
    review: join(target, 'review.json'),
    practice: join(target, 'practice.json'),
    snapshots: join(target, 'video-snapshots.json'),
    study: join(target, 'study.html'),
  };
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { output: { type: 'string' }, original: { type: 'boolean' }, reveals: { type: 'string' } },
  });
  if (positionals.length !== 3 || !values.output) {
    throw new Error('Usage: node scripts/catalog-study.mjs <catalog.sqlite> <id> <video> --output <new-directory> [--original] [--reveals <file>]');
  }
  const [database, id, video] = positionals;
  console.log(JSON.stringify(await buildCatalogStudy({ database, id, video, ...values })));
}

export async function runCli() {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

if (isCliEntry(import.meta.url)) await runCli();
