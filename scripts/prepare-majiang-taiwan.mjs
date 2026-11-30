import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const upstream = 'https://github.com/chymmike/majiang-taiwan.git';
const revision = '8119bb1f57fd8e97435c02b7f029c505283876cb';
const cacheDirectory = fileURLToPath(new URL('../.tmp/', import.meta.url));
const featurePatch = new URL('../simulator/majiang-taiwan.patch', import.meta.url);
const stagingPrefix = 'majiang-taiwan-stage-';
const buildMarker = 'open-mahjong-fixture-ready';
const repositoryEnvironment = new Set(['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_QUARANTINE_PATH', 'GIT_NAMESPACE', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT']);

async function findGit() {
  const systemRoots = process.platform === 'win32'
    ? [process.env.ProgramW6432, process.env.ProgramFiles, process.env['ProgramFiles(x86)'],
      process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs')]
    : [];
  const candidates = new Set(['git', ...systemRoots.filter(Boolean).map(path => join(path, 'Git', 'cmd', 'git.exe'))]);
  for (const selected of candidates) {
    try {
      await exec(selected, ['--version'], { windowsHide: true, timeout: 5000 });
      return selected;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  throw new Error('Git is required to prepare the local majiang-taiwan fixture.');
}

async function statIfPresent(path) {
  try { return await lstat(path); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function prepared(path, marker) {
  const info = await statIfPresent(path);
  if (!info) return false;
  if (info.isDirectory()) {
    const actual = await readFile(join(path, '.git', buildMarker), 'utf8').catch(error => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
      throw error;
    });
    if (actual === marker) return true;
  }
  throw new Error(`The fixture cache target exists without a matching build marker: ${path}`);
}

async function removeStaging(path, cache) {
  const actual = await realpath(path);
  if (dirname(actual) !== cache || !basename(actual).startsWith(stagingPrefix)) {
    throw new Error(`Refusing to remove a fixture staging directory outside the project cache: ${actual}`);
  }
  await rm(actual, { recursive: true, force: true, maxRetries: 4 });
}

/** Prepare the pinned local practice table and return its absolute directory. */
export async function prepareMajiangTaiwan() {
  const patch = await readFile(featurePatch);
  const hash = createHash('sha256').update(`${upstream}\n${revision}\n`).update(patch).digest('hex');
  const marker = `${revision}\n${hash}\n`;
  await mkdir(cacheDirectory, { recursive: true });
  if (!(await lstat(resolve(cacheDirectory))).isDirectory()) {
    throw new Error('The fixture cache must be an ordinary .tmp directory in the project.');
  }
  const cache = await realpath(cacheDirectory);
  const target = join(cache, `majiang-taiwan-${hash.slice(0, 20)}`);
  if (await prepared(target, marker)) return target;

  const git = await findGit();
  const staging = await mkdtemp(join(cache, stagingPrefix));
  try {
    const checkout = join(staging, 'checkout');
    const patchPath = join(staging, 'fixture.patch');
    await mkdir(checkout);
    await writeFile(patchPath, patch);
    // A caller running from a Git hook may export paths to its own worktree.
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !repositoryEnvironment.has(name.toUpperCase())));
    const run = (...args) => exec(git, ['-c', 'core.autocrlf=false', ...args], {
      cwd: checkout, env, windowsHide: true, timeout: 120000,
    });
    await run('init', '--quiet', '--template=');
    await run('remote', 'add', 'origin', upstream);
    await run('fetch', '--quiet', '--no-tags', '--depth=1', 'origin', revision);
    await run('checkout', '--quiet', '--detach', revision);
    await run('apply', '--check', '--index', '--', patchPath);
    await run('apply', '--index', '--', patchPath);
    await writeFile(join(checkout, '.git', buildMarker), marker, { flag: 'wx' });
    try { await rename(checkout, target); }
    catch (error) {
      if (!(await prepared(target, marker))) throw error;
    }
    return target;
  } finally {
    await removeStaging(staging, cache);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  console.log(await prepareMajiangTaiwan());
}
