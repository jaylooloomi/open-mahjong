import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const ageLimitMs = 300;
// Guarded practice actions recapture and compare the protected pixels before
// input. Leave room for physical capture, recognition and the durable log.
const guardedPracticeAgeLimitMs = 500;
const overlayAgeLimitMs = 850;
export const windowsRegionReselectionRequired = 'capture-region-reselection-required';
const validInteger = value => Number.isSafeInteger(value) && value >= 0;
const validLayoutValue = (value, limit) => validInteger(value) && value > 0 && value <= limit;
const unavailable = reason => ({ performed: false, reason });
const validEvidenceId = value => typeof value === 'string' && value.length > 0;
const practiceControlNames = new Set([
  'open-table', 'start', 'pass', 'chi', 'peng', 'kong', 'hu', 'ting', 'cancel-ting', 'chi-option', 'back', 'next-round',
]);
function clickResult(result, intentId, inputStatus, stepScoped) {
  if (intentId !== undefined) return { ...result, intentId, inputStatus };
  return stepScoped ? { ...result, inputStatus } : result;
}
function frameDigest(selection) {
  return selection.digest ??= createHash('sha256').update(selection.pixels).digest('base64');
}
function guardRegionsAt(boxes, frame, points) {
  if (!Array.isArray(boxes) || boxes.length < 1 || boxes.length > 32) return null;
  let checkedArea = 0;
  const result = [];
  for (const box of boxes) {
    if (!Array.isArray(box) || box.length !== 4 || !box.every(validInteger)) return null;
    const [x, y, width, height] = box;
    if (!width || !height || x + width > frame.width || y + height > frame.height) return null;
    checkedArea += width * height;
    if (checkedArea > frame.width * frame.height) return null;
    result.push([x, y, width, height]);
  }
  return points.every(([pointX, pointY]) => result.some(([x, y, width, height]) =>
    pointX >= x && pointX < x + width && pointY >= y && pointY < y + height)) ? result : null;
}

function practiceMarksAt(marks, frame) {
  if (!Array.isArray(marks) || !marks.length || marks.length > 21) return null;
  const seats = new Set();
  let tiles = 0;
  let recommendedTiles = 0;
  const result = [];
  for (const mark of marks) {
    if (!mark || typeof mark !== 'object') return null;
    const { x, y, width, height, label, recommended = false, role = 'tile', anchor } = mark;
    if (![x, y, width, height].every(validInteger) || width < 6 || height < 6 ||
        x + width > frame.width || y + height > frame.height || typeof label !== 'string' || !label.trim() ||
        typeof recommended !== 'boolean') return null;
    if (role === 'tile') {
      if (++tiles > 17 || recommended && ++recommendedTiles > 1 || label.length > 18 || anchor !== undefined) return null;
    } else if (role === 'seat' && ['bottom', 'left', 'top', 'right'].includes(anchor)) {
      if (seats.has(anchor) || recommended || width < 12 || height < 14 || label.length > 100 || label.split('\n').length > 5) return null;
      seats.add(anchor);
    } else return null;
    result.push({ x, y, width, height, label, recommended, role, ...(role === 'seat' && { anchor }) });
  }
  return result;
}

function validPresentation(result, marks, frame, firstTick, lastTick) {
  return result.markers === marks.length && validInteger(result.presentedTickMs) &&
    result.presentedTickMs >= firstTick && result.presentedTickMs < lastTick &&
    Array.isArray(result.presentation) && result.presentation.length === marks.length &&
    result.presentation.every((proof, index) => {
      const mark = marks[index];
      const offset = mark.role === 'seat' ? 2 : 3;
      return proof?.index === index && proof.role === mark.role && (mark.role !== 'seat' || proof.anchor === mark.anchor) &&
        proof.x === mark.x + offset && proof.y === mark.y + offset &&
        [proof.labelX, proof.labelY, proof.labelWidth, proof.labelHeight].every(validInteger) &&
        proof.labelWidth > 0 && proof.labelHeight > 0 &&
        proof.labelX + proof.labelWidth <= frame.width && proof.labelY + proof.labelHeight <= frame.height;
    });
}

function regionDigest(pixels, frameWidth, regions) {
  const hash = createHash('sha256');
  for (const [x, y, width, height] of regions) {
    if (width === frameWidth) {
      const offset = y * frameWidth * 3;
      hash.update(pixels.subarray(offset, offset + height * frameWidth * 3));
      continue;
    }
    for (let row = y; row < y + height; row++) {
      const offset = (row * frameWidth + x) * 3;
      hash.update(pixels.subarray(offset, offset + width * 3));
    }
  }
  return hash.digest('base64');
}
const refusedBeforeInput = new Set([
  'click-deadline-passed', 'click-frame-pixels-changed', 'click-target-not-current', 'mouse-button-in-use',
  'capture-region-occluded', 'capture-region-not-on-one-monitor', 'window-hidden-or-minimized', 'window-identity-changed',
  'overlay-hide-not-presented', 'overlay-still-visible', 'overlay-pixels-still-present',
  'capture-monitor-scale-unavailable', 'virtual-desktop-unavailable', 'window-client-unavailable', windowsRegionReselectionRequired,
  'window-click-target-unavailable', 'window-click-not-delivered',
  'invalid-click-pixel-guard',
]);

export function isWindowsWindowHandle(value) {
  // Win32 returns an opaque IntPtr; ToInt64 can preserve a negative sign.
  return Number.isSafeInteger(value) && value !== 0;
}

export function isWindowsCaptureRegion(region) {
  return Boolean(region && ['x', 'y', 'width', 'height'].every(key => validInteger(region[key])) &&
    region.width > 0 && region.height > 0 && region.width * region.height <= 4200000);
}

export function openWindowsWindowWorker() {
  if (process.platform !== 'win32') throw new Error('Windows capture needs an interactive Windows desktop.');
  const powershell = process.env.SystemRoot + '/System32/WindowsPowerShell/v1.0/powershell.exe';
  const script = fileURLToPath(new URL('./windows-source-worker.ps1', import.meta.url));
  const processHandle = spawn(powershell, ['-NoProfile', '-NonInteractive', '-File', script], { windowsHide: true });
  const lines = createInterface({ input: processHandle.stdout, crlfDelay: Infinity });
  let nextId = 0;
  let pending;
  let closed = false;
  let stderr = '';

  function settle(error, result) {
    if (!pending) return;
    const { resolve, reject, timer } = pending;
    pending = undefined;
    clearTimeout(timer);
    if (error) reject(error);
    else resolve(result);
  }

  function close(error = new Error('Windows capture worker closed.')) {
    if (closed) return;
    closed = true;
    settle(error);
    lines.close();
    processHandle.kill();
  }

  processHandle.stderr.setEncoding('utf8');
  processHandle.stderr.on('data', value => { stderr = (stderr + value).slice(-2500); });
  processHandle.on('error', close);
  processHandle.stdin.on('error', close);
  processHandle.on('exit', code => close(new Error(stderr.trim() || `Windows capture worker exited (${code}).`)));
  lines.on('line', line => {
    if (!pending) return;
    try {
      const message = JSON.parse(line);
      if (pending.id !== message.id) throw new Error('Unexpected Windows capture reply.');
      const failure = message.ok ? null : new Error(message.error);
      if (failure && message.captureDetails) failure.captureDetails = message.captureDetails;
      settle(failure, message.result);
    } catch (error) {
      close(error);
    }
  });

  return {
    request(command) {
      if (closed) throw new Error('Windows capture worker closed.');
      if (pending) throw new Error('Windows capture worker is busy.');
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => close(new Error('Windows capture worker timed out.')), 15000);
        pending = { id, resolve, reject, timer };
        processHandle.stdin.write(JSON.stringify({ ...command, id }) + '\n');
      });
    },
    close,
  };
}

/** Capture visible desktop pixels from a caller-selected window client rectangle. */
export function createWindowsWindowSource({ handle, region, processId = 0, layout,
  now = () => performance.now(), worker, recordActionIntent, practiceControls = false, initialFrameIndex = 0,
  captureMode = 'screen' } = {}) {
  if (!isWindowsWindowHandle(handle) || !validInteger(processId) || processId > 0xffffffff ||
      !isWindowsCaptureRegion(region)) {
    throw new TypeError('Provide the window handle and a client rectangle in physical pixels.');
  }
  if (recordActionIntent !== undefined && typeof recordActionIntent !== 'function') {
    throw new TypeError('Action intent recorder must be a function.');
  }
  if (!validInteger(initialFrameIndex)) throw new TypeError('Initial frame index must be a nonnegative safe integer.');
  const rectangle = { x: region.x, y: region.y, width: region.width, height: region.height };
  if (layout !== undefined) {
    if (!validLayoutValue(layout?.clientWidth, 0x7fffffff) || !validLayoutValue(layout.clientHeight, 0x7fffffff) ||
        !validLayoutValue(layout.dpi, 0xffffffff) || rectangle.x + rectangle.width > layout.clientWidth ||
        rectangle.y + rectangle.height > layout.clientHeight) {
      throw new TypeError('Windows capture layout must contain the region and identify the client DPI.');
    }
    layout = { clientWidth: layout.clientWidth, clientHeight: layout.clientHeight, dpi: layout.dpi };
  }
  const transport = worker ?? openWindowsWindowWorker();
  const usedActions = new Set();
  let sequence = initialFrameIndex;
  let live;
  let auto = false;
  let closed = false;
  let requiresReselection = false;
  let lastAttemptedFrame;
  let generation = 0;
  let pending;
  let overlayEpoch = 0;
  let overlayCreated = false;
  let overlayPreparation;

  async function request(command) {
    const active = transport.request(command);
    pending = active;
    try { return await active; }
    catch (error) {
      if (error.message === windowsRegionReselectionRequired) {
        requiresReselection = true;
        auto = false;
        generation++;
        live = null;
      }
      throw error;
    }
    finally { if (pending === active) pending = null; }
  }

  async function waitForOverlayRequest() {
    while (pending) await pending.catch(() => {});
  }

  async function clickAt(frame, controlClick, {
    runId, matchId, roundId, turnId, stepId, bounds, tile, control, deadlineAtMs, guardRegions,
    clickMode: suppliedClickMode,
  } = {}) {
    if (requiresReselection) return unavailable(windowsRegionReselectionRequired);
    if (controlClick && practiceControls !== true) return unavailable('practice-controls-disabled');
    if (!auto) return unavailable('automation-off');
    if (live?.frame !== frame || !frame?.geometry.foreground) return unavailable('frame-not-current');
    const stepScoped = controlClick || (practiceControls === true && stepId !== undefined);
    const defaultClickMode = stepScoped ? 'window' : 'pointer';
    const clickMode = suppliedClickMode === undefined ? defaultClickMode : suppliedClickMode;
    if (clickMode !== 'window' && (stepScoped || clickMode !== 'pointer')) return unavailable('invalid-click-mode');
    const evidenceIds = [runId, matchId, roundId, turnId];
    if (stepScoped) evidenceIds.push(stepId);
    if (!evidenceIds.every(validEvidenceId) || !Array.isArray(bounds) || bounds.length !== 4 ||
        !bounds.every(validInteger) || (controlClick ? !practiceControlNames.has(control) : !validEvidenceId(tile))) {
      return unavailable(controlClick ? 'missing-control-evidence' : 'missing-tile-evidence');
    }
    const [x, y, w, h] = bounds;
    if (w === 0 || h === 0 || x + w > frame.width || y + h > frame.height)
      return unavailable(controlClick ? 'invalid-control-bounds' : 'invalid-tile-bounds');
    const targetX = x + Math.floor(w / 2);
    const targetY = y + Math.floor(h / 2);
    const regions = guardRegions === undefined ? null : guardRegionsAt(guardRegions, frame, [[targetX, targetY]]);
    if (guardRegions !== undefined && (!stepScoped || !regions))
      return unavailable('invalid-click-pixel-guard');
    const cutoff = Math.min(deadlineAtMs, frame.observedAtMs + (regions ? guardedPracticeAgeLimitMs : ageLimitMs));
    if (!Number.isFinite(deadlineAtMs) || now() >= cutoff) return unavailable('click-deadline-passed');
    const key = JSON.stringify(evidenceIds);
    if (usedActions.has(key)) return unavailable('already-clicked');
    if (frame === lastAttemptedFrame) return unavailable('new-frame-required');
    const selection = live;
    const epoch = generation;
    await Promise.resolve();
    if (!auto || epoch !== generation || selection !== live) return unavailable('cancelled');
    if (now() >= cutoff) return unavailable('click-deadline-passed');
    if (usedActions.has(key)) return unavailable('already-clicked');
    if (frame === lastAttemptedFrame) return unavailable('new-frame-required');
    usedActions.add(key);
    lastAttemptedFrame = frame;
    let intentId;
    const windowMode = clickMode === 'window' ? { clickMode } : {};
    const actionEvidence = { runId, matchId, roundId, turnId, ...windowMode,
      ...(stepScoped && { stepId }), ...(controlClick ? { control } : { tile }) };
    try {
      const pixelGuard = regions ? { kind: controlClick ? 'practice-control-rectangles' : 'practice-discard-rectangles', regions,
        rgbSha256Base64: regionDigest(selection.pixels, frame.width, regions) } : null;
      const command = {
        op: 'click', handle, region: rectangle, processId, version: frame.geometry.version,
        ...windowMode,
        x: targetX, y: targetY,
        digest: frameDigest(selection),
        until: selection.tickMs + Math.floor(cutoff - frame.observedAtMs),
        ...(pixelGuard && { pixelGuard, ...(controlClick && { practiceControl: control }) }),
      };
      if (recordActionIntent) {
        const correlation = randomUUID();
        const { left, top } = frame.geometry;
        try {
          await recordActionIntent({
            intentId: correlation, ...actionEvidence, frameIndex: frame.frameIndex,
            window: { handle, processId, region: { ...rectangle }, geometryVersion: command.version },
            bounds: [x, y, w, h], clientPoint: { x: command.x, y: command.y },
            screenPoint: Number.isSafeInteger(left) && Number.isSafeInteger(top)
              ? { x: left + command.x, y: top + command.y } : null,
            rgbSha256Base64: command.digest, untilTickMs: command.until,
            ...(pixelGuard && { pixelGuard: { ...pixelGuard, regions: regions.map(box => [...box]) } }),
          });
        } catch {
          usedActions.delete(key);
          return unavailable('action-journal-unavailable');
        }
        intentId = correlation;
        const refusal = !auto || epoch !== generation || selection !== live ? 'cancelled'
          : now() >= cutoff ? 'click-deadline-passed' : null;
        if (refusal !== null) {
          usedActions.delete(key);
          return clickResult(unavailable(refusal), intentId, 'refused', stepScoped);
        }
      }
      const result = await request(command);
      if (pixelGuard && result.pixelGuardRgbSha256Base64 !== pixelGuard.rgbSha256Base64)
        throw new Error('window-click-unconfirmed');
      return clickResult({ performed: true, ...actionEvidence, frameIndex: frame.frameIndex,
        geometryVersion: frame.geometry.version, screenPoint: { x: result.x, y: result.y }, tickMs: result.tickMs,
        ...(pixelGuard && { pixelGuardRgbSha256Base64: result.pixelGuardRgbSha256Base64 }) },
      intentId, 'sent', stepScoped);
    } catch (error) {
      // A new frame is required after a known refusal. Uncertain input still consumes the action.
      const refused = refusedBeforeInput.has(error.message);
      if (refused) usedActions.delete(key);
      return clickResult(unavailable(error.message), intentId, refused ? 'refused' : 'unconfirmed', stepScoped);
    }
  }

  async function hideOverlay(release = false) {
    const epoch = ++overlayEpoch;
    if ((overlayCreated || release) && !closed) {
      await waitForOverlayRequest();
      if (epoch === overlayEpoch && !closed) {
        await request({ op: release ? 'overlay-release' : 'overlay-clear' }).then(() => {
          if (epoch === overlayEpoch) overlayCreated = false;
        }).catch(() => {});
      }
    }
    return { visible: false, reason: 'overlay-off', markers: 0 };
  }

  return Object.freeze({
    async capture() {
      if (closed) throw new Error('Windows capture source closed.');
      if (requiresReselection) throw new Error(windowsRegionReselectionRequired);
      live = null;
      const requestedAtMs = now();
      const windowCapture = captureMode === 'window';
      await waitForOverlayRequest();
      const result = await request({ op: 'capture', handle, region: rectangle, processId, ...(layout && { layout }),
        ...(windowCapture && { captureMode: 'window' }) });
      if (closed) throw new Error('Windows capture source closed.');
      const { tickMs, geometry, overlayVisible } = result;
      const pixels = Buffer.from(result.rgb, 'base64');
      if (!validInteger(tickMs) || !geometry?.version || !validInteger(geometry.processId) ||
          geometry.processId === 0 || processId && geometry.processId !== processId ||
          geometry.width !== rectangle.width || geometry.height !== rectangle.height ||
          pixels.length !== geometry.width * geometry.height * 3) throw new Error('Invalid Windows frame.');
      processId = geometry.processId;
      const { width, height } = geometry;
      const availableAtMs = now();
      // PrintWindow can wait for the target to paint. Its request time may
      // precede the pixels by most of a turn, so timestamp the returned frame.
      const observedAtMs = windowCapture ? availableAtMs : requestedAtMs;
      const frame = Object.freeze({
        handle, observedAtMs, availableAtMs, frameIndex: sequence++, width, height,
        geometry: Object.freeze(geometry), data: new Uint8Array(pixels),
        ...(practiceControls === true && typeof overlayVisible === 'boolean' && { overlayVisible }),
      });
      live = { frame, pixels, tickMs };
      return frame;
    },
    prepareOverlay() {
      if (closed) return Promise.resolve({ ready: false, reason: 'overlay-closed' });
      overlayPreparation ??= (async () => {
        await waitForOverlayRequest();
        if (closed) return { ready: false, reason: 'overlay-closed' };
        return request({ op: 'overlay-prepare' }).catch(error => ({ ready: false, reason: error.message }));
      })();
      return overlayPreparation;
    },
    async showOverlay(frame, marks, deadline) {
      const guarded = deadline !== null && typeof deadline === 'object';
      const deadlineAtMs = guarded ? deadline.deadlineAtMs : deadline;
      const refuse = async reason => {
        if (guarded && practiceControls === true) await hideOverlay();
        return { visible: false, reason, markers: 0 };
      };
      if (requiresReselection) return { visible: false, reason: windowsRegionReselectionRequired, markers: 0 };
      if (live?.frame !== frame || !frame?.geometry.foreground || closed)
        return refuse('frame-not-current');
      if (guarded && practiceControls !== true) return refuse('practice-controls-disabled');
      if (guarded) {
        if (!Number.isFinite(deadlineAtMs)) return refuse('overlay-expired');
        marks = practiceMarksAt(marks, frame);
        if (!marks) return refuse('invalid-overlay-labels');
      }
      const passiveOnly = guarded && marks.every(mark => mark.role === 'seat');
      const cutoff = Math.min(deadlineAtMs, frame.observedAtMs + (passiveOnly ? 2200 : overlayAgeLimitMs));
      if (!Number.isFinite(cutoff) || now() >= cutoff) return refuse('overlay-expired');
      const regions = guarded ? guardRegionsAt(deadline.guardRegions, frame, marks.filter(mark => mark.role === 'tile')
        .map(({ x, y, width, height }) => [x + Math.floor(width / 2), y + Math.floor(height / 2)])) : null;
      if (guarded && !regions) return refuse('invalid-overlay-pixel-guard');
      const epoch = ++overlayEpoch;
      await waitForOverlayRequest();
      if (epoch !== overlayEpoch || live?.frame !== frame || now() >= cutoff || closed)
        return { visible: false, reason: 'overlay-cancelled', markers: 0 };
      const selection = live;
      const until = selection.tickMs + Math.floor(cutoff - frame.observedAtMs);
      const retainAcrossCapture = guarded && deadline.retainAcrossCapture === true;
      const overlayHardUntil = retainAcrossCapture && Number.isFinite(deadline.hardDeadlineAtMs)
        ? selection.tickMs + Math.floor(deadline.hardDeadlineAtMs - frame.observedAtMs) : null;
      const pixelGuard = regions ? { kind: 'practice-overlay-rectangles', regions,
        rgbSha256Base64: regionDigest(selection.pixels, frame.width, regions) } : null;
      overlayCreated = true;
      try {
        const result = await request({
          op: 'overlay-show', handle, region: rectangle, processId, version: frame.geometry.version, marks,
          digest: frameDigest(selection), until, ...(pixelGuard && { practiceOverlay: true, pixelGuard, captureMode }),
          ...(retainAcrossCapture && { retainAcrossCapture, overlayHardUntil }),
        });
        if (guarded && result.visible) {
          if (epoch !== overlayEpoch || closed) return { visible: false, reason: 'overlay-cancelled', markers: 0 };
          const confirmedAtMs = now();
          if (confirmedAtMs >= cutoff) return refuse('overlay-expired');
          if (result.pixelGuardRgbSha256Base64 !== pixelGuard.rgbSha256Base64 ||
              !validPresentation(result, marks, frame, selection.tickMs, until)) return refuse('overlay-presentation-unconfirmed');
          return { ...result, reason: null, frameIndex: frame.frameIndex, confirmedAtMs };
        }
        return { ...result, reason: result.visible ? null : 'overlay-target-not-current' };
      } catch (error) {
        return { visible: false, reason: error.message, markers: 0,
          ...(error.captureDetails?.overlayRetained === true && { retainedPrevious: true }) };
      }
    },
    hideOverlay,
    setCaptureMode(value) {
      captureMode = value;
      auto = false;
      live = null;
      generation++;
    },
    releaseOverlay() {
      overlayPreparation = null;
      return hideOverlay(true);
    },
    setAutoEnabled(enabled) {
      auto = (captureMode === 'screen' || practiceControls === true) &&
        !closed && !requiresReselection && enabled === true;
      generation++;
    },
    click(frame, action) {
      return clickAt(frame, false, action);
    },
    clickControl(frame, action) {
      return clickAt(frame, true, action);
    },
    close() {
      closed = true;
      auto = false;
      live = null;
      transport.close();
    },
  });
}
