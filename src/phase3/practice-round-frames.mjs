import { mkdir, readdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { boardDisplayBitmap } from './practice-display-server.mjs';

const compress = promisify(gzip);

export function createPracticeRoundFrames(logPath) {
  const directory = logPath && join(dirname(logPath), 'round-frames');
  let scope;
  let lastFrame;
  let settled = false;

  async function clear() {
    if (!directory) return;
    const names = await readdir(directory).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return [];
    });
    for (const name of names) {
      if (/^frame-\d+\.bmp(?:\.gz)?$/u.test(name)) await unlink(join(directory, name));
    }
    lastFrame = undefined;
  }

  async function observe({ table, frame }) {
    if (!directory) return;
    if (table.state.observation === 'settlement') {
      if (!settled) await clear();
      settled = true;
      return;
    }
    if (table.roundId && table.state.observation === 'table') {
      const round = JSON.stringify([table.runId, table.matchId, table.roundId]);
      if (scope !== round) {
        if (scope !== undefined) await clear();
        scope = round;
        settled = false;
      }
    }
    if (!scope || settled || !Number.isSafeInteger(frame.frameIndex) || frame.frameIndex === lastFrame ||
        frame.data?.byteLength !== frame.width * frame.height * 3) return;
    if (lastFrame === undefined) await mkdir(directory, { recursive: true });
    const bytes = await compress(boardDisplayBitmap(frame), { level: 1 });
    await writeFile(join(directory, 'frame-' + frame.frameIndex + '.bmp.gz'), bytes);
    lastFrame = frame.frameIndex;
  }

  return { observe, clear };
}
