import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { normalizePanelLayout, validPanelLayout } from '../../web/shared/panel-layout.mjs';

export function panelLayoutPreferences(surface, directory = join(process.env.LOCALAPPDATA || join(homedir(), '.config'), 'Open Mahjong', 'layouts')) {
  const file = join(directory, `${surface}.json`);
  return {
    async read() {
      let layout;
      try { layout = JSON.parse(await readFile(file, 'utf8')); }
      catch (error) {
        if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
        throw error;
      }
      return normalizePanelLayout(layout, surface);
    },
    async write(layout) {
      if (!validPanelLayout(layout, surface)) throw new TypeError('Invalid panel layout');
      await mkdir(directory, { recursive: true });
      const temporary = join(directory, `${surface}-${randomUUID()}.tmp`);
      try {
        await writeFile(temporary, JSON.stringify(layout) + '\n', { flag: 'wx' });
        await rename(temporary, file);
      } finally {
        await unlink(temporary).catch(() => {});
      }
    },
  };
}

// The caller verifies the local origin and session path before accepting writes.
export async function servePanelLayout(request, response, store, { surface = 'windows-dashboard' } = {}) {
  const send = (status, value) => response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
  }).end(JSON.stringify(value));
  if (request.method === 'GET') {
    try { return send(200, normalizePanelLayout(await store.read(), surface)); }
    catch { return send(503, null); }
  }

  let layout;
  try {
    let body = '';
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
      body += chunk;
      if (Buffer.byteLength(body) > 256) return send(413, null);
    }
    layout = JSON.parse(body);
    if (!validPanelLayout(layout, surface)) return send(400, null);
  } catch { return send(400, null); }

  try {
    await store.write(layout);
    return send(200, layout);
  } catch { return send(503, null); }
}
