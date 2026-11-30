import { isCliEntry } from '../src/shared/cli-entry.mjs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, mkdirSync, writeFileSync } from 'node:fs';
import { makeVisionDescriptor } from '../src/phase1/vision.mjs';
import { localProfileOutput, visionProfileFiles } from '../src/shared/local-vision-profiles.mjs';
import { mediaToolPath } from '../src/shared/media.mjs';

const width = 1150;
const height = 720;
const annotationSource = '3aa71c0ff7d279d2bc0eced365343a36bb7ec947ffb5d93e0dfd47f115c86450';

const handReferences = [
  [25, 0, '6m 6m 1p 6p 7p 8p 1s 4s 6s 6s N N N C P P'],
  [40, 0, '6m 6m 1p 2p 3p 6p 7p 8p 4s 6s 6s N N N P P'],
  [60, 3, '6m 6m 1p 2p 3p 6p 7p 8p 6s 6s N N N'],
  [123, 3, '4m 5m 2p 4p 6p 6p 3s 3s 5s 6s N C P'],
  [183, 3, '4m 5m 4p 5p 6p 6p 3s 3s 5s 6s 6s C C'],
  [230, 3, '1m 2m 3m 3m 5m 6m 9m 9m 2p 4p 6p 7p C'],
  [330, 0, '3m 8m 9m 2p 3p 3p 4p 7p 7p 7p 7p 8p 1s 3s 4s 4s'],
  [446, 3, '4m 6m 8m 9m 8p 9p 1s 2s 2s E W W F'],
  [610, 0, '1m 2m 4m 5m 6m 1p 2p 4p 3s 4s 7s E W N C F'],
  [1090, 3, '1m 2m 3m 7m 8m 9m 6p 7p 5s 6s 7s S S'],
  [1700, 3, '3p 7p 7p 9p 1s 1s 2s 3s 6s 7s 8s 8s 8s'],
  [2200, 6, '3p 3p 7p 7p 5s 6s 7s 9s 9s 9s'],
  [3200, 0, '2m 4m 5m 6m 1p 2p 2p 3p 4p 8p 9p 6s 8s 9s E C'],
];

const hudReferences = [
  [20, '64', 'E', 'E', 'W'], [25, '57', 'E', 'E', 'W'], [40, '50', 'E', 'E', 'W'],
  [60, '45', 'E', 'E', 'W'], [95, '34', 'E', 'E', 'W'], [118, '60', 'E', 'S', 'W'],
  [123, '59', 'E', 'S', 'W'], [230, '55', 'E', 'E', 'E'], [290, '26', 'E', 'E', 'E'],
  [294, '24', 'E', 'E', 'E'], [447, '49', 'E', 'S', 'N'], [450, '48', 'E', 'S', 'N'],
  [465, '41', 'E', 'S', 'N'], [610, '60', 'E', 'N', 'E'], [1240, '34', 'E', 'E', 'S'],
  [1700, '37', 'E', 'W', 'N'],
];

const timerReferences = [[60, 575, 376, '4'], [95, 298, 327, '2'], [97, 575, 376, '5'], [294, 575, 470, '2']];

const discardReferences = [
  [60, 312, 317, 'W 2m -'], [60, 613, 236, '7s F 1p W'], [60, 732, 317, '5s 9p F'],
  [95, 505, 236, '- W 3m 7s F 1p W'], [95, 624, 317, '5m 5p 5s 5s 9p F'],
  [95, 252, 441, '1s 4s 6s'], [446, 312, 317, 'E W 4s'], [446, 685, 236, '2p C'],
  [446, 696, 317, '9p E 1s N'], [446, 252, 441, '1m'],
  [450, 649, 236, 'F 2p C'], [294, 505, 236, '1s 1m C 9p 9s F P'],
  [294, 588, 317, '8s 9s 2p 2s S N E'], [3830, 576, 236, '8s 5s 1m W N'],
  [3830, 624, 317, '9s W 8p 1m N 7p'], [3830, 312, 317, 'W 1s C 2p'],
];

const meldReferences = [[446, 12, 'P P P'], [230, 12, 'W W W'], [183, 12, 'E E E'], [1090, 12, '4m 4m 4m'], [3830, 12, '6m 5m 7m']];

function readFrame(ffmpeg, video, timeSeconds) {
  const result = spawnSync(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-ss', String(timeSeconds), '-i', video,
    '-map', '0:v:0', '-frames:v', '1', '-vf', `scale=${width}:${height}`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1',
  ], { maxBuffer: width * height * 4, windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0 || result.stdout?.length !== width * height * 3) {
    throw new Error(`Could not build profile at ${timeSeconds}s: ${result.stderr?.toString().trim() ?? 'incomplete frame'}`);
  }
  return { data: result.stdout, width, height };
}

function cyanDigitRuns(frame) {
  const runs = [];
  let left = null;
  for (let x = 792; x <= 833; x++) {
    let hasInk = false;
    for (let y = 16; y < 45; y++) {
      const offset = (y * width + x) * 3;
      const [r, g, b] = frame.data.subarray(offset, offset + 3);
      if (g > 120 && b > 120 && r < Math.min(g, b) * 0.74) { hasInk = true; break; }
    }
    if (hasInk && left === null) left = x;
    if ((x === 833 || !hasInk) && left !== null) {
      if (x - left >= 3) runs.push([left, 15, x - left, 30]);
      left = null;
    }
  }
  return runs;
}

export async function buildVisionProfile(video, ffmpeg = process.env.FFMPEG_PATH ?? mediaToolPath('ffmpeg')) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(video)) hash.update(chunk);
  if (hash.digest('hex') !== annotationSource) {
    throw new Error('This video does not match the source of the profile annotations. Other videos may be analyzed after the profile is built.');
  }
  const profile = { tiles: [], digits: [], winds: [], terminal: [], flowers: [] };
  const cache = new Map();
  const frameAt = time => {
    if (!cache.has(time)) cache.set(time, readFrame(ffmpeg, video, time));
    return cache.get(time);
  };
  function add(group, time, label, bounds, mode) {
    if (label === '-') return;
    const code = makeVisionDescriptor(frameAt(time), bounds, mode);
    if (code && !profile[group].some(([type, signature]) => type === label && signature === code)) profile[group].push([label, code]);
  }
  for (const [time, start, sequence] of handReferences) {
    sequence.split(' ').forEach((label, i) => {
      add('tiles', time, label, [Math.round(7 + 65.625 * (start + i)) + 6, 575, 53, 91], 'tile');
    });
  }
  for (const [time, x, y, sequence] of discardReferences) {
    sequence.split(' ').forEach((label, i) => add('tiles', time, label, [x + i * 36 + 3, y + 3, 29, 35], 'tile'));
  }
  for (const [time, x, sequence] of meldReferences) {
    sequence.split(' ').forEach((label, i) => add('tiles', time, label, [x + i * 57 + 5, 587, 46, 67], 'tile'));
  }
  for (const [time, wall, prevalent, dealer, seat] of hudReferences) {
    const runs = cyanDigitRuns(frameAt(time));
    if (runs.length === wall.length) runs.forEach((bounds, i) => add('digits', time, wall[i], bounds, 'cyan'));
    add('winds', time, prevalent, [22, 679, 25, 23], 'white');
    add('winds', time, dealer, [69, 679, 25, 23], 'white');
    add('winds', time, seat, [1112, 678, 25, 23], 'white');
  }
  for (const [time, x, y, label] of timerReferences) {
    add('digits', time, label, [x - 16, y - 19, 32, 38], 'white');
  }
  add('flowers', 95, '梅', [235, 484, 29, 35], 'tile');
  add('flowers', 95, '菊', [271, 484, 29, 35], 'tile');
  add('flowers', 446, '春', [235, 484, 29, 35], 'tile');
  add('terminal', 194, 'win', [272, 1, 69, 63], 'yellow');
  return profile;
}

export async function runCli() {
  const source = process.argv[2];
  if (!source) throw new Error('Usage: node scripts/build-vision-profile.mjs <reference video>');
  const profile = await buildVisionProfile(source);
  const target = localProfileOutput(visionProfileFiles.templates);
  mkdirSync(new URL('./', target), { recursive: true });
  writeFileSync(target, JSON.stringify(profile));
  console.log(JSON.stringify(Object.fromEntries(Object.entries(profile).map(([name, refs]) => [name, refs.length]))));
}

if (isCliEntry(import.meta.url)) await runCli();
