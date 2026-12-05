import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { panelLayoutPreferences, servePanelLayout } from '../shared/panel-layout-preferences.mjs';

const assetRoot = new URL('../../web/phase3/', import.meta.url);
const assets = {
  '': ['board-display.html', 'text/html; charset=utf-8'],
  'board-display.css': ['board-display.css', 'text/css; charset=utf-8'],
  'board-display.mjs': ['board-display.mjs', 'text/javascript; charset=utf-8'],
  'board-display-client.mjs': ['board-display-client.mjs', 'text/javascript; charset=utf-8'],
  'windows-board-transport.mjs': ['windows-board-transport.mjs', 'text/javascript; charset=utf-8'],
  'panel-layout.mjs': ['../shared/panel-layout.mjs', 'text/javascript; charset=utf-8'],
  'panel-layout.css': ['../shared/panel-layout.css', 'text/css; charset=utf-8'],
  'practice-tiles.png': ['../../simulator/majiang-taiwan/img/tiles/default-tileset.png', 'image/png'],
};
const maxBodyBytes = 256;
const headers = {
  'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
};

export function boardDisplayBitmap(frame) {
  const { width, height, data } = frame;
  const stride = Math.ceil(width * 3 / 4) * 4;
  const output = Buffer.alloc(54 + stride * height);
  output.write('BM', 0);
  output.writeUInt32LE(output.length, 2);
  output.writeUInt32LE(54, 10);
  output.writeUInt32LE(40, 14);
  output.writeInt32LE(width, 18);
  output.writeInt32LE(-height, 22);
  output.writeUInt16LE(1, 26);
  output.writeUInt16LE(24, 28);
  output.writeUInt32LE(output.length - 54, 34);
  for (let y = 0; y < height; y++) {
    let target = 54 + y * stride;
    for (let x = 0; x < width; x++) {
      const origin = (y * width + x) * 3;
      output[target++] = data[origin + 2];
      output[target++] = data[origin + 1];
      output[target++] = data[origin];
    }
  }
  return output;
}

export async function readBoardDisplayAssets() {
  return Object.fromEntries(await Promise.all(Object.entries(assets).map(async ([path, [file, mime]]) =>
    [path, { body: await readFile(new URL(file, assetRoot)), mime }])));
}

export async function servePracticeDisplay({ port = 0, command, initial, onNoViewers, recordingDirectory, recordingPreference, replayEvent,
  layoutStore = panelLayoutPreferences('board-display') }) {
  const prefix = '/' + randomBytes(24).toString('base64url') + '/';
  const subscribers = new Set();
  const pictures = new Map();
  const bundled = await readBoardDisplayAssets();
  let latest = initial;
  let origin;

  function subscription(res) {
    if (subscribers.size >= 8) return res.writeHead(503, headers).end();
    res.writeHead(200, { ...headers, 'Content-Type': 'text/event-stream; charset=utf-8' });
    const peer = { res, pending: false, last: null };
    subscribers.add(peer);
    res.once('close', () => {
      if (subscribers.delete(peer) && subscribers.size === 0) onNoViewers?.();
    });
    res.on('drain', () => {
      peer.pending = false;
      flush(peer);
    });
    flush(peer);
  }

  function flush(peer) {
    if (peer.pending || !latest || peer.last === latest) return;
    peer.last = latest;
    peer.pending = !peer.res.write('data: ' + JSON.stringify(latest) + '\n\n');
  }

  function publish(model, frame = null) {
    if (frame && model.frameIndex === frame.frameIndex) {
      pictures.set(frame.frameIndex, { frame, bytes: null });
      if (pictures.size > 4) pictures.delete(pictures.keys().next().value);
    }
    latest = model;
    for (const peer of subscribers) flush(peer);
  }

  function dispatchResponse(res, code, body, mime) {
    res.writeHead(code, { ...headers, ...(mime && { 'Content-Type': mime }) }).end(body);
  }

  const server = createServer(async (req, res) => {
    const path = req.url ?? '';
    if (!path.startsWith(prefix)) return dispatchResponse(res, 404);
    const key = path.slice(prefix.length);
    if (recordingPreference && key === 'recording-setting' && req.method === 'GET') {
      const value = await readFile(recordingPreference, 'utf8').catch(() => 'false');
      return dispatchResponse(res, 200, value === 'true' ? 'true' : 'false', 'application/json');
    }
    const video = /^recording\/([a-f0-9-]{36})\.(webm|mp4)$/u.exec(key);
    if (req.method === 'POST' && req.headers.origin === origin &&
        (recordingPreference && key === 'recording-setting' || recordingDirectory && video)) {
      try {
        const chunks = [];
        let length = 0;
        for await (const chunk of req) {
          length += chunk.length;
          if (length > (video ? 8 * 1024 * 1024 : 8)) return dispatchResponse(res, 413);
          chunks.push(chunk);
        }
        const body = Buffer.concat(chunks);
        if (video) {
          await mkdir(recordingDirectory, { recursive: true });
          await appendFile(join(recordingDirectory, video[1] + '.' + video[2]), body);
        } else {
          const setting = body.toString();
          if (!['true', 'false'].includes(setting)) return dispatchResponse(res, 400);
          await writeFile(recordingPreference, setting);
        }
        return dispatchResponse(res, 204);
      } catch { return dispatchResponse(res, 500); }
    }
    if (key === 'layout' && (req.method === 'GET' || req.method === 'POST' && req.headers.origin === origin &&
        req.headers['content-type'] === 'application/json')) {
      for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
      return servePanelLayout(req, res, layoutStore, { surface: 'board-display' });
    }
    if (req.method === 'GET') {
      const asset = Object.hasOwn(bundled, key) ? bundled[key] : null;
      if (asset) return dispatchResponse(res, 200, asset.body, asset.mime);
      if (key === 'events') return subscription(res);
      const replay = /^replay\/([0-9a-f-]{36})\/([0-9]+)$/iu.exec(key);
      if (replay && replayEvent && latest?.sessionId === replay[1]) {
        try {
          const result = await replayEvent(replay[1], Number(replay[2]));
          if (result) return dispatchResponse(res, 200, JSON.stringify(result), 'application/json; charset=utf-8');
          return dispatchResponse(res, 404);
        } catch { return dispatchResponse(res, 500); }
      }
      const index = /^frame\/([0-9]+)\.bmp$/u.exec(key)?.[1];
      const picture = index === undefined ? null : pictures.get(Number(index));
      if (picture) {
        picture.bytes ??= boardDisplayBitmap(picture.frame);
        return dispatchResponse(res, 200, picture.bytes, 'image/bmp');
      }
    }
    if (req.method === 'POST' && key === 'control' && req.headers.origin === origin &&
        req.headers['content-type'] === 'application/json' && command) {
      try {
        let text = '';
        for await (const chunk of req) {
          text += chunk;
          if (Buffer.byteLength(text) > maxBodyBytes) throw new Error('control-too-large');
        }
        const state = await command(JSON.parse(text));
        return dispatchResponse(res, 200, JSON.stringify(state), 'application/json; charset=utf-8');
      } catch (error) {
        return dispatchResponse(res, 400, JSON.stringify({ error: error.message }), 'application/json; charset=utf-8');
      }
    }
    return dispatchResponse(res, 404);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  origin = 'http://127.0.0.1:' + server.address().port;
  return {
    url: origin + prefix,
    publish,
    async close() {
      for (const { res } of subscribers) res.end();
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    },
  };
}
