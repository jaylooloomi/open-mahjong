import { isWindowsCaptureRegion, isWindowsWindowHandle, openWindowsWindowWorker } from './windows-source.mjs';

const isPositiveInteger = value => Number.isSafeInteger(value) && value > 0;
const isProcessId = value => isPositiveInteger(value) && value <= 0xffffffff;

async function withWorker(worker, resolve) {
  const transport = worker ?? openWindowsWindowWorker();
  try { return await resolve(transport); }
  finally { if (transport !== worker) transport.close(); }
}

function validateTarget(target) {
  if (!isWindowsWindowHandle(target?.handle) || !isProcessId(target.processId) ||
      !isPositiveInteger(target.clientWidth) || !isPositiveInteger(target.clientHeight) ||
      !isPositiveInteger(target.dpi) || typeof target.title !== 'string') {
    throw new Error('Invalid Windows target metadata.');
  }
  return target;
}

async function readTargets(worker) {
  const result = await worker.request({ op: 'list-targets' });
  if (!Array.isArray(result?.targets)) throw new Error('Invalid Windows target list.');
  return result.targets.map(validateTarget);
}

/** Read metadata for visible top-level windows without capturing desktop pixels. */
export async function listWindowsTargets({ worker } = {}) {
  return withWorker(worker, readTargets);
}

/** Resolve the caller's window and region, pinning its process identity before capture starts. */
export async function resolveWindowsTarget({ title, handle, processId = 0, region, wholeClient = false } = {}, { worker } = {}) {
  const byTitle = title !== undefined;
  if (byTitle ? typeof title !== 'string' || !title.trim() || handle !== undefined : !isWindowsWindowHandle(handle)) {
    throw new TypeError('Provide one exact window title or a nonzero window handle.');
  }
  if (processId !== 0 && !isProcessId(processId)) throw new TypeError('Invalid Windows process ID.');
  if (typeof wholeClient !== 'boolean' || (wholeClient ? region !== undefined : !isWindowsCaptureRegion(region))) {
    throw new TypeError('Provide a client rectangle in physical pixels or select the whole client area.');
  }

  return withWorker(worker, async transport => {
    if (byTitle) {
      const matches = (await readTargets(transport)).filter(target => target.title === title);
      if (matches.length === 0) throw new Error('No visible window has that exact title.');
      if (matches.length > 1) throw new Error('Multiple windows share that exact title. Select a window handle.');
      if (processId !== 0 && matches[0].processId !== processId) throw new Error('window-identity-changed');
      ({ handle, processId } = matches[0]);
    }
    const target = validateTarget(await transport.request({ op: 'describe-target', handle, processId }));
    if (target.handle !== handle || (processId !== 0 && target.processId !== processId) ||
        (byTitle && target.title !== title)) {
      throw new Error('window-identity-changed');
    }
    const rectangle = wholeClient
      ? { x: 0, y: 0, width: target.clientWidth, height: target.clientHeight }
      : { x: region.x, y: region.y, width: region.width, height: region.height };
    if (!isWindowsCaptureRegion(rectangle)) throw new Error('Window client area is too large. Provide a smaller crop.');
    if (rectangle.x + rectangle.width > target.clientWidth || rectangle.y + rectangle.height > target.clientHeight) {
      throw new Error('capture-region-outside-client');
    }
    return { ...target, region: rectangle };
  });
}
