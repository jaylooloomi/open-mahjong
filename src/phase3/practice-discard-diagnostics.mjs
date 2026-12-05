import { writeFile, rename } from 'node:fs/promises';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { boardDisplayBitmap } from './practice-display-server.mjs';

const compress = promisify(gzip);
const beforeMs = 2000;
const afterMs = 1000;
const maxFrames = 32;
const maxFrameBytes = 4 * 1024 * 1024;

export function createPracticeDiscardDiagnostics(log) {
  let frames = [];
  let turn;
  let pending;
  let saving;

  function observe({ table, frame }) {
    if (!log.path || !frame.data || frame.data.byteLength > maxFrameBytes) return;
    const { timeMs } = table.source;
    const { activeSeat, discardHistory, observation } = table.state;
    const scope = JSON.stringify([table.runId, table.matchId, table.roundId, frame.geometry.version]);
    if (frames.at(-1)?.scope !== scope) {
      frames = [];
      pending = undefined;
      turn = undefined;
    }
    frames = frames.filter(item => timeMs - item.timeMs <= beforeMs).slice(1 - maxFrames);
    const sample = { scope, timeMs, frame: { ...frame, data: Buffer.from(frame.data) } };
    frames.push(sample);
    const hasDiscard = ({ seat, timeMs: start }, end) => discardHistory?.some(discard =>
      discard.position === seat && discard.ordering === 'observed' &&
      discard.source?.timeMs >= start && discard.source?.timeMs <= end);
    if (pending && hasDiscard(pending.last, pending.until - afterMs)) pending = undefined;
    if (pending) {
      if (pending.frames.length < maxFrames) pending.frames.push(sample);
      if (timeMs >= pending.until) {
        const { frames: samples, from, to } = pending;
        pending = undefined;
        const path = log.path + '.discard-gap.json.gz';
        saving = (async () => {
          const images = samples.map(item => ({ timeMs: item.timeMs, frameIndex: item.frame.frameIndex,
            bmp: boardDisplayBitmap(item.frame).toString('base64') }));
          await writeFile(path + '.tmp', await compress(JSON.stringify({ from, to, frames: images })));
          await rename(path + '.tmp', path);
          await log.record('discard-gap-frames-saved', { from, to, frameCount: images.length });
        })().catch(error => log.record('discard-gap-frames-error', { reason: error.message }).catch(() => {}))
          .finally(() => { saving = undefined; });
      }
    }
    if (observation !== 'table' || !activeSeat || !table.roundId) { turn = undefined; return; }
    if (turn?.seat === activeSeat) return;
    const last = turn;
    turn = { seat: activeSeat, timeMs };
    if (!last || pending || saving) return;
    if (!hasDiscard(last, timeMs)) {
      pending = { frames: frames.slice(-22), from: last.seat, to: activeSeat, last, until: timeMs + afterMs };
    }
  }
  return { observe, flush: () => saving };
}
