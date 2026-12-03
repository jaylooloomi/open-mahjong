import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { majiangTaiwanAtlasPath, majiangTaiwanSignatureSize, sampleRenderedMajiangTaiwanTile } from '../src/phase1/majiang-taiwan-tiles.mjs';
import { majiangTaiwanGameDirectory, prepareMajiangTaiwan } from './prepare-majiang-taiwan.mjs';

const { values } = parseArgs({ options: { 'game-dir': { type: 'string' }, output: { type: 'string' } } });
const gameDir = values['game-dir'] ? resolve(values['game-dir']) : await prepareMajiangTaiwan();
const output = resolve(values.output ?? majiangTaiwanAtlasPath);
const windows = process.platform === 'win32';
const programFiles = process.env.ProgramFiles ?? 'C:\\Program Files';
const runtime = join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies');
const bundledPython = join(runtime, 'python', windows ? 'python.exe' : 'bin/python3');
const bundledGit = join(programFiles, 'Git', 'cmd', 'git.exe');
const bundledChrome = join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe');
const python = process.env.OPEN_MAHJONG_PYTHON ?? (existsSync(bundledPython) ? bundledPython : 'python3');
const git = process.env.OPEN_MAHJONG_GIT ?? (windows && existsSync(bundledGit) ? bundledGit : 'git');
const chrome = process.env.OPEN_MAHJONG_BROWSER ?? (windows && existsSync(bundledChrome) ? bundledChrome : undefined);
const require = createRequire(import.meta.url);
const loadPackage = (name, override) => {
  const bundled = join(runtime, 'node', 'node_modules', name);
  return require(override ?? (existsSync(bundled) ? bundled : name));
};
const run = promisify(execFile);
const faceNames = [...'smp'].flatMap(suit => Array.from({ length: 9 }, (_, index) => `${index + 1}${suit}`))
  .concat([...`ESWNFCP`], Array.from({ length: 8 }, (_, index) => `flower-${index + 1}`));
const tilesDir = join(gameDir, 'img', 'tiles', 'small');
const { width, height } = majiangTaiwanSignatureSize;
const rawProgram = `
from PIL import Image
from pathlib import Path
import base64, json, sys

path, width, height, count = sys.argv[1:]
box = (int(width), int(height))
signatures = []
for index in range(int(count)):
    with Image.open(Path(path) / (str(index) + '.jpg')) as source:
        pixels = source.convert('RGB').resize(box, Image.Resampling.BOX).tobytes()
    signatures.append(base64.b64encode(pixels).decode('ascii'))
print(json.dumps(signatures))
`;

const positions = Array.from({ length: 8 }, (_, variant) => faceNames.map((_, index) => ({ index, compact: variant >= 4,
  x: 10 + (index % 14) * 30 + variant * 0.25,
  y: 10 + variant * 118 + Math.floor(index / 14) * 38.3 + variant * 0.25,
}))).flat();
const stylesheetPaths = ['/src/css/base-colors.css', '/src/css/colors.css', '/src/css/tiles.css'];
const markup = `<!doctype html><meta charset="utf-8">${stylesheetPaths.map(path => `<link rel="stylesheet" href="${path}">`).join('')}
<style>:root{--ph:3.2em}body{background:#f5f0dc}[tile]{position:absolute;margin:0!important}
[tile][locked]{width:21.6875px;height:29.5625px}</style>
${positions.map(({ index, x, y, compact }) => `<game-tile tile="${index}" ${compact ? 'locked' : ''} style="left:${x}px;top:${y}px"></game-tile>`).join('')}`;

async function captureRenderedSignatures() {
  const { chromium } = loadPackage('playwright', process.env.OPEN_MAHJONG_PLAYWRIGHT);
  const { PNG } = loadPackage('pngjs');
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  const server = createServer(async (request, response) => {
    const path = request.url;
    if (path === '/') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(markup);
      return;
    }
    const css = stylesheetPaths.includes(path);
    if (request.method !== 'GET' || !css && !/^\/img\/tiles\/small\/(?:[0-9]|[1-3][0-9]|4[01])\.jpg$/u.test(path)) {
      response.writeHead(404).end();
      return;
    }
    try {
      const asset = await readFile(join(gameDir, path.slice(1)));
      response.writeHead(200, { 'Content-Type': css ? 'text/css; charset=utf-8' : 'image/jpeg' }).end(asset);
    } catch {
      response.writeHead(404).end();
    }
  });
  try {
    await new Promise((accept, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', accept);
    });
    const page = await browser.newPage({ viewport: { width: 1060, height: 970 }, deviceScaleFactor: 1 });
    await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'networkidle' });
    const bounds = await page.locator('game-tile').evaluateAll(tiles => tiles.map(tile => {
      const { x, y, width, height } = tile.getBoundingClientRect();
      return { index: Number(tile.getAttribute('tile')), compact: tile.hasAttribute('locked'), x, y, width, height };
    }));
    if (bounds.length !== positions.length || bounds.some(rect => rect.width < (rect.compact ? 21 : 25) ||
        rect.height < (rect.compact ? 29 : 35))) {
      throw new Error('The majiang-taiwan tile reference page did not render at the expected size.');
    }
    const image = PNG.sync.read(await page.screenshot());
    const rgb = new Uint8Array(image.width * image.height * 3);
    for (let source = 0, target = 0; target < rgb.length; source += 4, target += 3) {
      rgb[target] = image.data[source];
      rgb[target + 1] = image.data[source + 1];
      rgb[target + 2] = image.data[source + 2];
    }
    const frame = { width: image.width, height: image.height, rgb };
    const rendered = Object.fromEntries(faceNames.map(face => [face, []]));
    const compact = Object.fromEntries(faceNames.map(face => [face, []]));
    for (const rect of bounds) (rect.compact ? compact : rendered)[faceNames[rect.index]].push(sampleRenderedMajiangTaiwanTile(frame, rect));
    return { renderedSignatures: rendered, compactSignatures: compact };
  } finally {
    await browser.close();
    if (server.listening) await new Promise(resolve => server.close(resolve));
  }
}

const [{ stdout: revision }, { stdout: samples }, references] = await Promise.all([
  run(git, ['-C', gameDir, 'rev-parse', 'HEAD'], { windowsHide: true }),
  run(python, ['-c', rawProgram, tilesDir, String(width), String(height), String(faceNames.length)], { windowsHide: true }),
  captureRenderedSignatures(),
]);
const signatures = Object.fromEntries(JSON.parse(samples).map((value, index) => [faceNames[index], value]));
const source = gameDir === majiangTaiwanGameDirectory
  ? `open-mahjong@${revision.trim()}:simulator/majiang-taiwan/img/tiles/small`
  : `majiang-taiwan@${revision.trim()}:img/tiles/small`;
const atlas = { source, width, height, signatures, ...references };
await mkdir(dirname(output), { recursive: true });
const pending = `${output}.${randomUUID()}.tmp`;
try {
  await writeFile(pending, `${JSON.stringify(atlas, null, 2)}\n`, { flag: 'wx' });
  await rename(pending, output);
} finally {
  await rm(pending, { force: true });
}
console.log(`Prepared ${faceNames.length} local tile signatures at ${output}`);
