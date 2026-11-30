import { isCliEntry } from '../shared/cli-entry.mjs';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { buildVideoSeekIndex, decodeVideo, probeMedia, videoPresentationTimes } from '../shared/media.mjs';
import { prepareLocalProfiles } from '../phase1/prepare-profiles.mjs';
import { compileRiskCalibration } from './phase2-calibration.mjs';

export function parseVideoRange(header, size) {
  if (header === undefined) return { start: 0, end: size - 1, partial: false };
  const range = /^bytes=(\d*)-(\d*)$/u.exec(header);
  if (!range || (!range[1] && !range[2])) return null;
  const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  if (![start, end].every(Number.isSafeInteger) || start > end || end >= size) return null;
  return { start, end, partial: true };
}

async function mediaHash(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function clipOffsets(path, mediaId, profileSource) {
  if (!path) return { originalOffsetMs: 0, originalOffsetFrame: 0 };
  const technical = JSON.parse(await readFile(path, 'utf8')).technical;
  if (!technical?.passed || technical.clip?.sha256 !== mediaId) throw new Error('影片與裁切驗收清單不符。');
  if (profileSource && technical.original?.sha256 !== await mediaHash(profileSource)) {
    throw new Error('原片與裁切驗收清單不符。');
  }
  const mapping = technical.mapping;
  if (!Number.isFinite(mapping?.sourceOffsetMs) || mapping.sourceOffsetMs < 0 ||
      !Number.isSafeInteger(mapping.sourceFirstFrame) || mapping.sourceFirstFrame < 0) {
    throw new Error('裁切驗收清單缺少原片定位。');
  }
  return { originalOffsetMs: mapping.sourceOffsetMs, originalOffsetFrame: mapping.sourceFirstFrame };
}

// Decode only through the frame already presented by the player. Restart a
// decoder on a seek rather than scanning an unwatched segment.
export function createPresentedFrameReader(open) {
  let decoder;
  let current;
  let work = Promise.resolve();

  async function stop() {
    const opened = decoder;
    decoder = current = undefined;
    await opened?.return();
  }

  return {
    read(index) {
      const result = work.then(async () => {
        if (!decoder || !current || index < current.frameIndex || index - current.frameIndex > 90) {
          await stop();
          decoder = open(index)[Symbol.asyncIterator]();
        }
        while (!current || current.frameIndex < index) {
          const frame = await decoder.next();
          if (frame.done) throw new Error('無法取得實際呈現的影片影格。');
          current = frame.value;
        }
        if (current.frameIndex !== index) throw new Error('影片解碼與呈現影格不符。');
        return current;
      });
      work = result.catch(() => stop().catch(() => {}));
      return result;
    },
    async close() {
      await work;
      await stop();
    },
  };
}

function respondJson(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

const contentType = { html: 'text/html', mjs: 'text/javascript', css: 'text/css' };
const publicAssets = new Map([
  ['/phase2-app.mjs', '/web/phase2/phase2-app.mjs'],
  ['/phase2-calibration.mjs', '/src/phase2/phase2-calibration.mjs'],
  ['/phase2-contract.mjs', '/src/phase2/phase2-contract.mjs'],
  ['/phase2-hand-efficiency.mjs', '/src/phase2/phase2-hand-efficiency.mjs'],
  ['/phase2-interface.css', '/web/phase2/phase2-interface.css'],
  ['/phase2-interface.mjs', '/web/phase2/phase2-interface.mjs'],
  ['/phase2/phase2-opponent-waits-panel.mjs', '/web/phase2/phase2-opponent-waits-panel.mjs'],
  ['/phase2-mock.mjs', '/src/phase2/phase2-mock.mjs'],
  ['/phase2-opponent-waits.mjs', '/src/phase2/phase2-opponent-waits.mjs'],
  ['/phase2-risk.mjs', '/src/phase2/phase2-risk.mjs'],
  ['/phase2-strategy-profile.mjs', '/src/phase2/phase2-strategy-profile.mjs'],
  ['/phase2-strategy-rules.mjs', '/src/phase2/phase2-strategy-rules.mjs'],
  ['/phase2-strategy.mjs', '/src/phase2/phase2-strategy.mjs'],
  ['/phase2-vision.mjs', '/src/phase2/phase2-vision.mjs'],
  ['/phase2.html', '/web/phase2/phase2.html'],
  ['/rules-tw16.mjs', '/src/shared/rules-tw16.mjs'],
  ['/study-calls.mjs', '/src/shared/study-calls.mjs'],
]);
const canonicalAssets = new Set(publicAssets.values());

export async function servePhaseTwo({ video, manifest, profileSource, profile, calibration, port = 0 }) {
  const file = resolve(video);
  const [media, info, mediaId, strategyMarkdown, calibrationModel] = await Promise.all([
    probeMedia(file), stat(file), mediaHash(file), profile ? readFile(profile, 'utf8') : null,
    calibration ? readFile(calibration, 'utf8').then(JSON.parse) : null,
  ]);
  compileRiskCalibration(calibrationModel);
  const offsets = await clipOffsets(manifest, mediaId, profileSource);
  const clipsIndex = await buildVideoSeekIndex(file, { frameCount: media.frameCount });
  const config = {
    ...media, ...offsets, mediaId, strategyMarkdown, calibrationModel, videoUrl: '/phase2-video',
    frameTimesMs: videoPresentationTimes(clipsIndex),
  };
  const profiles = await prepareLocalProfiles(profileSource ?? file);
  if (!profiles.base) throw new Error('無法準備影片辨識設定。');
  const { recognizePhaseTwoFrame } = await import('./phase2-live-frame.mjs');
  const frames = createPresentedFrameReader(index => decodeVideo(file, {
    seekIndex: clipsIndex, startMs: Math.max(0, config.frameTimesMs[index] - 0.001),
  }));

  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'");
    try {
      const host = '127.0.0.1:' + server.address().port;
      if (request.headers.host !== host) {
        respondJson(response, 403, { error: '只接受本機播放器的連線。' });
        return;
      }
      if (request.method === 'POST' && request.url === '/phase2-frame') {
        const origin = 'http://' + host;
        if ((request.headers.origin && request.headers.origin !== origin) ||
            request.headers['content-type'] !== 'application/json') {
          respondJson(response, 403, { error: '不接受此影格來源。' });
          return;
        }
        let body = '';
        for await (const chunk of request) {
          if (body.length <= 128) body += chunk.toString('utf8', 0, 129);
        }
        const info = /^\s*\{\s*"index"\s*:\s*(\d+)\s*\}\s*$/u.exec(body);
        const index = Number(info?.[1]);
        if (body.length > 128 || !Number.isSafeInteger(index) || index < 0 || index >= config.frameTimesMs.length) {
          respondJson(response, 400, { error: '影片影格索引無效。' });
          return;
        }
        const frame = await frames.read(index);
        if (!response.destroyed) respondJson(response, 200, await recognizePhaseTwoFrame(frame));
        return;
      }
      if (!['GET', 'HEAD'].includes(request.method)) {
        respondJson(response, 405, { error: '不支援此操作。' });
        return;
      }
      if (request.url === '/phase2-config') {
        respondJson(response, 200, config);
        return;
      }
      if (request.url === '/phase2-video') {
        const range = parseVideoRange(request.headers.range, info.size);
        if (!range) {
          response.writeHead(416, { 'Content-Range': `bytes */${info.size}` });
          response.end();
          return;
        }
        const { start, end, partial } = range;
        const headers = { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 };
        if (partial) headers['Content-Range'] = `bytes ${start}-${end}/${info.size}`;
        response.writeHead(partial ? 206 : 200, headers);
        if (request.method === 'HEAD') response.end();
        else createReadStream(file, { start, end }).on('error', () => response.destroy()).pipe(response);
        return;
      }
      const requested = request.url;
      const path = requested === '/' ? publicAssets.get('/phase2.html') : requested;
      const canonical = publicAssets.get(path);
      if (canonical && canonical !== path) {
        response.writeHead(302, { Location: canonical });
        response.end();
        return;
      }
      if (canonicalAssets.has(path)) {
        const bytes = await readFile(new URL('../..' + path, import.meta.url));
        response.writeHead(200, { 'Content-Type': contentType[path.split('.').at(-1)] + '; charset=utf-8' });
        response.end(request.method === 'HEAD' ? undefined : bytes);
        return;
      }
      respondJson(response, 404, { error: '找不到資源。' });
    } catch (error) {
      if (response.headersSent) response.destroy();
      else if (!response.destroyed) respondJson(response, error.code === 'ENOENT' ? 404 : 500, { error: error.message });
    }
  });
  await new Promise((done, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', reject);
      done();
    });
  });
  return {
    url: 'http://127.0.0.1:' + server.address().port + '/', config,
    async close() {
      await new Promise((done, reject) => server.close(error => error ? reject(error) : done()));
      await frames.close();
    },
  };
}

export async function runCli() {
  try {
    const { values } = parseArgs({ options: {
      video: { type: 'string' }, manifest: { type: 'string' },
      'profile-source': { type: 'string' }, profile: { type: 'string' }, calibration: { type: 'string' }, port: { type: 'string' },
    } });
    if (!values.video) throw new Error('請指定 --video <mp4>，裁切片可提供 --manifest 和 --profile-source。');
    const server = await servePhaseTwo({ ...values, profileSource: values['profile-source'], port: Number(values.port ?? 43182) });
    console.log(server.url);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

if (isCliEntry(import.meta.url)) await runCli();
