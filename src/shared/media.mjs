import { execFile, spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { delimiter, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

const runFile = promisify(execFile);
const toolPaths = new Map();
const seekIndexes = new WeakMap();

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

async function probe(file, args, options = {}) {
  try {
    const { stdout } = await runFile(mediaToolPath('ffprobe'), [
      '-v', 'error', '-select_streams', 'v:0', ...args, file,
    ], { windowsHide: true, ...options });
    return stdout;
  } catch (error) {
    throw toolError('ffprobe', error);
  }
}

export async function probeMedia(path) {
  const file = resolve(path);
  const result = JSON.parse(await probe(file, ['-show_streams', '-show_format', '-of', 'json']));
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

async function fileVersion(file) {
  const result = await stat(file, { bigint: true });
  return [result.size, result.mtimeNs, result.ctimeNs].join(':');
}

function roundedRatio(numerator, denominator) {
  const magnitude = numerator < 0n ? -numerator : numerator;
  const result = (magnitude + denominator / 2n) / denominator;
  return Number(numerator < 0n ? -result : result);
}

export async function buildVideoSeekIndex(path, { frameCount } = {}) {
  const file = resolve(path);
  const version = await fileVersion(file);
  const info = JSON.parse(await probe(file, [
    '-show_entries', 'format=start_time:stream=time_base,nb_frames', '-of', 'json',
  ]));
  const stream = info.streams?.[0];
  const declaredCount = Number(stream?.nb_frames);
  const expectedCount = frameCount ?? declaredCount;
  if (!Number.isSafeInteger(expectedCount) || expectedCount < 1) {
    throw new Error('Source seeking needs an independently known video frame count.');
  }
  if (Number.isSafeInteger(declaredCount) && declaredCount > 0 && declaredCount !== expectedCount) {
    throw new Error('The decoded video count disagrees with the container frame count.');
  }
  const [numerator, denominator] = stream?.time_base?.split('/').map(Number) ?? [];
  if (!Number.isSafeInteger(numerator) || numerator < 1
      || !Number.isSafeInteger(denominator) || denominator < 1) {
    throw new Error('Source seeking needs a valid video time base.');
  }
  const startTime = Number(info.format?.start_time ?? 0);
  if (!Number.isFinite(startTime)) throw new Error('The video timestamp origin is invalid.');
  // FFmpeg's -start_at_zero subtracts the format start time, stored in microseconds.
  const originPts = roundedRatio(
    BigInt(Math.round(startTime * 1000000)) * BigInt(denominator),
    1000000n * BigInt(numerator),
  );
  const packetPts = (await probe(file, ['-show_entries', 'packet=pts', '-of', 'csv=p=0'], {
    maxBuffer: Math.max(1024 * 1024, expectedCount * 28),
  })).trim().split(/\r?\n/).map((line) => (line.trim() ? Number(line) : NaN));
  if (packetPts.length !== expectedCount || packetPts.some((pts) => !Number.isSafeInteger(pts))) {
    throw new Error('The video packets do not provide one valid timestamp per source frame.');
  }
  packetPts.sort((a, b) => a - b);
  const ordinals = new Map();
  for (let index = 0; index < packetPts.length; index++) {
    const pts = packetPts[index] - originPts;
    if (!Number.isSafeInteger(pts) || ordinals.has(pts)) {
      throw new Error('The video has ambiguous presentation timestamps.');
    }
    packetPts[index] = pts;
    ordinals.set(pts, index);
  }
  if (version !== await fileVersion(file)) {
    throw new Error('Source video changed while constructing the seek index.');
  }
  const seekIndex = Object.freeze({ frameCount: expectedCount });
  seekIndexes.set(seekIndex, { file, version, numerator, denominator, packetPts, ordinals });
  return seekIndex;
}

export function videoPresentationTimes(index) {
  const seek = seekIndexes.get(index);
  if (!seek) throw new Error('Video presentation times require a source seek index.');
  return seek.packetPts.map(pts => pts * seek.numerator * 1000 / seek.denominator);
}

function seekCoverage(seek, { startMs, endMs, sampleIntervalMs, maxFrames }) {
  const { packetPts, numerator, denominator } = seek;
  const seconds = (index) => packetPts[index] * (numerator / denominator);
  function lowerBound(targetSeconds) {
    let low = 0;
    let high = packetPts.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (seconds(middle) < targetSeconds) low = middle + 1;
      else high = middle;
    }
    return low;
  }
  let next = startMs > 0 ? lowerBound(startMs / 1000) : 0;
  const end = endMs === undefined ? packetPts.length : lowerBound(endMs / 1000);
  let count = 0;
  return {
    accept(index) {
      if (!this.hasNext() || index !== next) {
        throw new Error('Source seek did not decode the expected frame at index ' + next + '.');
      }
      const previousTime = seconds(next);
      next++;
      count++;
      if (sampleIntervalMs > 0) {
        while (next < end && (seconds(next) - previousTime) < sampleIntervalMs / 1000) next++;
      }
    },
    hasNext() { return next < end && (maxFrames === undefined || count < maxFrames); },
  };
}

function createFrameMetadata(stderr, selectedOnly, seek) {
  const interfaceLines = createInterface({ input: stderr, crlfDelay: Infinity });
  const queue = [];
  const diagnostics = [];
  let waiter;
  let closed = false;
  let metadataError;
  let timeBaseMs;
  let timeBaseNumerator;
  let timeBaseDenominator;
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
      timeBaseNumerator = Number(baseMatch[1]);
      timeBaseDenominator = Number(baseMatch[2]);
      timeBaseMs = timeBaseNumerator * 1000 / timeBaseDenominator;
      return;
    }
    const frameMatch = /^\[showinfo@(source|selected) @ [^\]]+\]\s+n:\s*(\d+)\s+pts:\s*(\S+)/.exec(line);
    if (!frameMatch) return;
    const [, tag, index, rawPts] = frameMatch;
    if (tag === 'source') {
      const pts = Number(rawPts);
      let frameIndex = Number(index);
      if (seek && Number.isSafeInteger(pts) && Number.isFinite(timeBaseMs)) {
        let indexedPts = pts;
        if (timeBaseNumerator !== seek.numerator || timeBaseDenominator !== seek.denominator) {
          const commonNumerator = BigInt(pts) * BigInt(timeBaseNumerator) * BigInt(seek.denominator);
          const commonDenominator = BigInt(timeBaseDenominator) * BigInt(seek.numerator);
          indexedPts = commonNumerator % commonDenominator === 0n
            ? Number(commonNumerator / commonDenominator) : NaN;
        }
        frameIndex = seek.ordinals.get(indexedPts);
        if (frameIndex === undefined) {
          metadataError = new Error('Decoded presentation timestamp is absent from the seek index.');
        }
      }
      source = {
        pts,
        frameIndex,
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
  const config = frameOptions(options, media);
  const { width, height, sampleIntervalMs, startMs, endMs, maxFrames } = config;
  let seek;
  if (options.seekIndex !== undefined) {
    seek = seekIndexes.get(options.seekIndex);
    if (!seek || seek.file !== file || seek.version !== await fileVersion(file)) {
      throw new Error('Seek index does not match this version of the source video.');
    }
  }
  const coverage = seek && seekCoverage(seek, config);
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
  // Seek slightly before the window so FFmpeg's microsecond rounding cannot drop a boundary frame.
  const inputSeekMs = seek ? Math.max(0, startMs - 1) : 0;
  if (inputSeekMs) args.push('-ss', (inputSeekMs / 1000).toFixed(6));
  if (endMs !== undefined) args.push('-t', String((endMs + 1 - inputSeekMs) / 1000));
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
  const metadata = createFrameMetadata(child.stderr, selection.length > 0, seek);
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
        coverage?.accept(origin.frameIndex);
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
    if (coverage?.hasNext()) throw new Error('Source seek ended before decoding the requested frames.');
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
