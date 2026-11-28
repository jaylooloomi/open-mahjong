import { execFile, spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

const runFile = promisify(execFile);
const toolPaths = new Map();

export function mediaToolPath(name) {
  if (toolPaths.has(name)) return toolPaths.get(name);

  const windows = process.platform === 'win32';
  const filename = windows ? name + '.exe' : name;
  const envKey = 'OPEN_MAHJONG_' + name.toUpperCase();
  const explicit = process.env[envKey];
  if (explicit) return explicit;

  const siblingKey = name === 'ffmpeg' ? 'OPEN_MAHJONG_FFPROBE' : 'OPEN_MAHJONG_FFMPEG';
  const sibling = process.env[siblingKey];
  const search = (process.env.PATH ?? '').split(delimiter).filter(Boolean);
  if (sibling) search.unshift(dirname(sibling));

  if (windows && process.env.LOCALAPPDATA) {
    search.push(join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'));
    const packages = join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages');
    if (existsSync(packages)) {
      const ffmpegPackages = readdirSync(packages, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && entry.name.startsWith('Gyan.FFmpeg_'));
      for (const entry of ffmpegPackages) {
        const folder = join(packages, entry.name);
        for (const build of readdirSync(folder, { withFileTypes: true })) {
          if (build.isDirectory() && build.name.startsWith('ffmpeg-')) {
            search.push(join(folder, build.name, 'bin'));
          }
        }
      }
    }
  }

  const found = search.map((folder) => join(folder, filename)).find(existsSync) ?? filename;
  toolPaths.set(name, found);
  return found;
}

function toolError(name, error) {
  if (error.code === 'ENOENT') {
    return new Error(
      name + ' is required. Install FFmpeg or set OPEN_MAHJONG_' + name.toUpperCase() + '.',
      { cause: error },
    );
  }
  return error;
}

export async function probeMedia(path) {
  const file = resolve(path);
  let result;
  try {
    const { stdout } = await runFile(mediaToolPath('ffprobe'), [
      '-v', 'error', '-select_streams', 'v:0', '-show_streams', '-show_format',
      '-of', 'json', file,
    ], { windowsHide: true });
    result = JSON.parse(stdout);
  } catch (error) {
    throw toolError('ffprobe', error);
  }
  const stream = result.streams?.[0];
  if (!stream?.width || !stream?.height) {
    throw new Error('No decodable video stream found in ' + file);
  }
  const duration = Number(result.format?.duration ?? stream.duration);
  const frameCount = Number(stream.nb_frames);
  return {
    frameCount: Number.isSafeInteger(frameCount) && frameCount > 0 ? frameCount : null,
    width: stream.width,
    height: stream.height,
    codec: stream.codec_name ?? null,
    durationMs: Number.isFinite(duration) ? duration * 1000 : null,
  };
}

function createFrameMetadata(stderr, selectedOnly) {
  const interfaceLines = createInterface({ input: stderr, crlfDelay: Infinity });
  const queue = [];
  const diagnostics = [];
  let waiter;
  let closed = false;
  let metadataError;
  let timeBaseMs;
  let source;

  function publish(metadata) {
    if (waiter) {
      waiter(metadata);
      waiter = undefined;
    } else {
      queue.push(metadata);
    }
  }

  interfaceLines.on('line', (line) => {
    if (!line.startsWith('[showinfo@')) {
      if (diagnostics.length === 20) diagnostics.shift();
      diagnostics.push(line);
      return;
    }
    const baseMatch = /^\[showinfo@source @ [^\]]+\] config in time_base: (\d+)\/(\d+)/.exec(line);
    if (baseMatch) {
      timeBaseMs = Number(baseMatch[1]) * 1000 / Number(baseMatch[2]);
      return;
    }
    const frameMatch = /^\[showinfo@(source|selected) @ [^\]]+\]\s+n:\s*(\d+)\s+pts:\s*(\S+)/.exec(line);
    if (!frameMatch) return;
    const [, tag, index, rawPts] = frameMatch;
    if (tag === 'source') {
      const pts = Number(rawPts);
      source = {
        pts,
        frameIndex: Number(index),
        timeMs: pts * timeBaseMs,
      };
      if (!Number.isFinite(source.timeMs)) {
        metadataError = new Error('FFmpeg reported a frame without a presentation timestamp.');
      }
      if (!selectedOnly) publish(source);
    } else if (source && source.pts === Number(rawPts)) {
      publish(source);
    } else {
      metadataError = new Error('Could not associate a decoded frame with its source timestamp.');
    }
  });
  interfaceLines.once('close', () => {
    closed = true;
    if (waiter) waiter(null);
    waiter = undefined;
  });

  return {
    async next() {
      if (metadataError) throw metadataError;
      if (queue.length) return queue.shift();
      if (closed) return null;
      const metadata = await new Promise((resolveFrame) => { waiter = resolveFrame; });
      if (metadataError) throw metadataError;
      return metadata;
    },
    get diagnostics() { return diagnostics.join('\n'); },
    close() { interfaceLines.close(); },
  };
}

function frameOptions(options, media) {
  const { sampleIntervalMs = 0, startMs = 0, endMs, maxFrames } = options;
  const { width = media.width, height = media.height } = options;
  if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1) {
    throw new Error('Decoded frame dimensions must be positive integers.');
  }
  if (!Number.isFinite(sampleIntervalMs) || sampleIntervalMs < 0
      || !Number.isFinite(startMs) || startMs < 0
      || (endMs !== undefined && (!Number.isFinite(endMs) || endMs <= startMs))) {
    throw new Error('Invalid media sampling interval or timestamp range.');
  }
  if (maxFrames !== undefined && (!Number.isSafeInteger(maxFrames) || maxFrames < 1)) {
    throw new Error('maxFrames must be a positive integer.');
  }
  return { width, height, sampleIntervalMs, startMs, endMs, maxFrames };
}

export async function* decodeVideo(path, options = {}) {
  const file = resolve(path);
  const media = await probeMedia(file);
  const { width, height, sampleIntervalMs, startMs, endMs, maxFrames } = frameOptions(options, media);
  const filters = ['showinfo@source=checksum=0'];
  const selection = [];
  if (startMs > 0) selection.push('gte(t,' + startMs / 1000 + ')');
  if (endMs !== undefined) selection.push('lt(t,' + endMs / 1000 + ')');
  if (sampleIntervalMs > 0) {
    selection.push('(isnan(prev_selected_t)+gte(t-prev_selected_t,' + sampleIntervalMs / 1000 + '))');
  }
  if (selection.length) {
    filters.push("select='" + selection.join('*') + "'", 'showinfo@selected=checksum=0');
  }
  if (width !== media.width || height !== media.height) {
    filters.push('scale=' + width + ':' + height + ':flags=area');
  }

  const args = ['-hide_banner', '-nostdin', '-nostats', '-loglevel', 'info', '-xerror',
    '-filter_threads', '1', '-copyts', '-start_at_zero', '-noautorotate'];
  if (endMs !== undefined) args.push('-t', String((endMs + 1) / 1000));
  args.push('-i', file, '-map', '0:v:0', '-an', '-sn', '-dn', '-vf', filters.join(','));
  if (maxFrames !== undefined) args.push('-frames:v', String(maxFrames));
  args.push('-fps_mode', 'passthrough', '-threads:v', '1', '-pix_fmt', 'rgb24',
    '-c:v', 'rawvideo', '-f', 'rawvideo', 'pipe:1');

  const child = spawn(mediaToolPath('ffmpeg'), args, {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const outcome = new Promise((finish) => {
    child.once('error', (error) => finish({ error: toolError('ffmpeg', error) }));
    child.once('close', (code) => finish({ code }));
  });
  const metadata = createFrameMetadata(child.stderr, selection.length > 0);
  const size = width * height * 3;
  let frame;
  let used = 0;
  let pending = false;
  let previousOrigin;
  try {
    for await (const chunk of child.stdout) {
      let offset = 0;
      while (offset < chunk.length) {
        frame ??= Buffer.allocUnsafe(size);
        const copied = chunk.copy(frame, used, offset, offset + Math.min(size - used, chunk.length - offset));
        used += copied;
        offset += copied;
        if (used < size) continue;
        const origin = await metadata.next();
        if (!origin) {
          pending = true;
          break;
        }
        if (previousOrigin && (origin.timeMs < previousOrigin.timeMs
            || origin.frameIndex <= previousOrigin.frameIndex)) {
          throw new Error('FFmpeg reported source frames outside presentation order.');
        }
        previousOrigin = origin;
        yield { data: frame, width, height, timeMs: origin.timeMs, frameIndex: origin.frameIndex };
        frame = undefined;
        used = 0;
      }
      if (pending) break;
    }
    if (pending) {
      throw new Error('FFmpeg returned pixels without matching timestamp metadata.');
    }
    const result = await outcome;
    if (result.error) throw result.error;
    if (result.code !== 0) throw new Error('FFmpeg could not decode the media.\n' + metadata.diagnostics);
    if (used !== 0) throw new Error('FFmpeg returned an incomplete image frame.');
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    metadata.close();
    await outcome;
  }
}

export async function readImage(path, options = {}) {
  for await (const frame of decodeVideo(path, { ...options, maxFrames: 1 })) return frame;
  throw new Error('No image frame found in ' + resolve(path));
}
