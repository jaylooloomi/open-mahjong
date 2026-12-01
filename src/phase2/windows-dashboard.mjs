import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { setTimeout } from 'node:timers/promises';
import { panelLayoutPreferences, servePanelLayout } from '../shared/panel-layout-preferences.mjs';
import { boardDisplayBitmap, readBoardDisplayAssets } from '../phase3/practice-display-server.mjs';
import { phaseTwoAdviceDeadline } from './phase2-contract.mjs';
import { DEFAULT_STRATEGY_PROFILE } from './phase2-strategy.mjs';
import { windowsBoardDisplayModel } from './windows-board-display-model.mjs';
import { createWindowsPhaseTwoLive } from './windows-live.mjs';
import { createWindowsEventTimeline } from './windows-event-timeline.mjs';

const staticFiles = {
  '/': ['dashboard.html', 'text/html; charset=utf-8'],
  '/dashboard.mjs': ['dashboard.mjs', 'text/javascript; charset=utf-8'],
  '/live-events.mjs': ['live-events.mjs', 'text/javascript; charset=utf-8'],
  '/dashboard.css': ['dashboard.css', 'text/css; charset=utf-8'],
  '/shared/panel-layout.css': ['../shared/panel-layout.css', 'text/css; charset=utf-8'],
  '/shared/panel-layout.mjs': ['../shared/panel-layout.mjs', 'text/javascript; charset=utf-8'],
  '/phase2-interface.css': ['../phase2/phase2-interface.css', 'text/css; charset=utf-8'],
  '/phase2/phase2-opponent-waits-panel.mjs': ['../phase2/phase2-opponent-waits-panel.mjs', 'text/javascript; charset=utf-8'],
};
const assets = new URL('../../web/windows/', import.meta.url);
const leaseMs = 3500;
const validViewer = value => /^[a-f0-9-]{36}$/u.test(value ?? '');
const boardPositions = ['bottom', 'left', 'top', 'right'];
const locator = table => table ? {
  runId: table.runId, matchId: table.matchId, roundId: table.roundId, turnId: table.turnId, source: table.source,
} : {};
const timelineJournalEntry = event => ({ type: 'timeline', at: new Date().toISOString(), event });

function summarizeBoardEvidence(state) {
  if (state?.observation !== 'table') return null;
  const seats = state.seats ?? [];
  const coverage = tiles => Array.isArray(tiles) ? {
    read: tiles.filter(tile => typeof tile === 'string').length, seen: tiles.length,
  } : null;
  return {
    remainingTiles: Number.isSafeInteger(state.remainingTiles) && state.remainingTiles >= 0 ? state.remainingTiles : null,
    hand: coverage(seats.find(seat => seat.position === 'bottom')?.hand),
    rivers: boardPositions.map(position => {
      const index = seats.findIndex(seat => seat.position === position);
      const seat = seats[index];
      const visible = Array.isArray(seat?.visibleDiscards);
      const discards = coverage(visible ? seat.visibleDiscards : seat?.discards);
      const partial = visible || (state.issues ?? []).some(issue => issue.path === `/seats/${index}/discards`);
      return { position, coverage: discards && (!partial || discards.seen > 0) ? { ...discards, partial } : null };
    }),
  };
}

export async function serveWindowsDashboard({ handle, region, processId, layout, profile = DEFAULT_STRATEGY_PROFILE,
  port = 43183, record, calibrationModel, selectTarget, initialClickMode = 'pointer', createLive = createWindowsPhaseTwoLive,
  layoutStore = panelLayoutPreferences('windows-dashboard'), boardLayoutStore = panelLayoutPreferences('board-display') } = {}) {
  const boardAssets = await readBoardDisplayAssets();
  const styles = Object.keys(profile.styles);
  const recordActionIntent = record ? intent => record([{ type: 'action-intent', intent }], { durable: true }) : undefined;
  let clickMode = initialClickMode;
  const openTarget = (target, style) => createLive({ ...target, style, profile, calibrationModel, recordActionIntent, clickMode });
  let live = openTarget({ handle, region, processId, layout });
  const key = randomBytes(32).toString('base64url');
  const viewers = new Map();
  const previews = new Map();
  const timeline = createWindowsEventTimeline();
  const abort = new AbortController();
  let controller = null;
  let lastHeartbeat = 0;
  let paused = false;
  let armed = false;
  let journalFailed = false;
  let generation = 0;
  let revision = 0;
  let previewIndex = 0;
  let current = null;
  let lastAction = null;
  let lastResult = null;
  let lastRecordedDecision = null;
  let lastRecordedCapture = null;
  let refusalTurn = null;
  const recordedRefusals = new Set();
  let status = 'waiting';
  let activeTick;
  let selection;
  let selectionNotice = null;

  function setArmed(value) {
    armed = value === true;
    live.setAutoEnabled(armed);
  }

  function failJournal() {
    journalFailed = true;
    setArmed(false);
  }

  function invalidate(reason) {
    generation++;
    setArmed(false);
    const cleared = ['blocked', 'waiting', 'closed', 'selecting'].includes(reason)
      ? live.setOverlayEnabled(false) : live.clearOverlay();
    current = null;
    previews.clear();
    status = selection && reason !== 'closed' ? 'selecting' : reason;
    if (reason !== 'blocked') lastRecordedCapture = null;
    return cleared;
  }

  function snapshot(id) {
    const now = performance.now();
    const cutoff = current?.table ? phaseTwoAdviceDeadline(current.table) : null;
    const active = cutoff !== null && now < cutoff;
    const { preview = null, table = null } = current ?? {};
    return { controller: id === controller, revision, status, paused, armed, clickMode, journalFailed, preview, lastAction, lastResult,
      eventSequence: timeline.latest(),
      selectionNotice,
      foreground: current?.foreground ?? false,
      overlay: live.overlayStatus(),
      observation: table?.state?.observation ?? null,
      boardEvidence: current?.boardEvidence ?? null,
      opponentWaits: current?.opponentWaits ?? null,
      turn: table?.turn ?? null, source: table?.source ?? null, strategy: live.strategyStatus(),
      validMs: active ? cutoff - now : 0,
      decision: active ? current?.decision : null, blocked: current?.blocked ?? null, refusal: current?.refusal ?? null };
  }

  function flushViewer(id, viewer) {
    if (viewer.response.destroyed || viewer.response.writableEnded || viewer.writeBlocked || viewer.sentRevision === revision) return;
    viewer.sentRevision = revision;
    const state = snapshot(id);
    const model = viewer.boardView ? windowsBoardDisplayModel(state, { table: current?.table,
      events: timeline.read(Math.max(0, timeline.latest() - 100)).events,
      canReselect: typeof selectTarget === 'function', styles }) : state;
    viewer.writeBlocked = !viewer.response.write(`data: ${JSON.stringify(model)}\n\n`);
  }

  function publish() {
    revision++;
    for (const [id, viewer] of viewers) flushViewer(id, viewer);
  }

  function release(id, response, reason) {
    const viewer = viewers.get(id);
    if (!viewer || viewer.response !== response) return;
    viewers.delete(id);
    if (controller === id) {
      controller = null;
      if (selection?.id === id) {
        const obsolete = selection;
        selection = null;
        obsolete.cancel.abort();
      }
      paused = false;
      invalidate(reason);
      publish();
    }
    if (!response.destroyed && !response.writableEnded) response.end();
  }

  async function writeJournal(entries) {
    if (!record || journalFailed || entries.length === 0) return;
    try {
      await record(entries);
    } catch {
      failJournal();
      if (!abort.signal.aborted) publish();
    }
  }

  function captureTransition(status, reason, table, foreground = null, recognition = null) {
    if (!record || journalFailed) return null;
    const observation = table?.state?.observation;
    const key = JSON.stringify([status, reason, foreground, observation, recognition]);
    if (key === lastRecordedCapture) return null;
    lastRecordedCapture = key;
    return { type: 'capture-status', at: new Date().toISOString(), status, reason,
      ...(typeof foreground === 'boolean' && { foreground }), ...(observation && { observation }),
      ...(recognition && { recognition }), ...locator(table) };
  }

  function preIntentRefusal(action, table) {
    const reason = action?.reason;
    if (!table?.turnId || !reason || ['already-clicked', 'new-frame-required', 'automation-off'].includes(reason)) return null;
    const id = JSON.stringify([table.runId, table.matchId, table.roundId, table.turnId]);
    if (id !== refusalTurn) {
      refusalTurn = id;
      recordedRefusals.clear();
    }
    if (recordedRefusals.has(reason)) return null;
    recordedRefusals.add(reason);
    return { type: 'action-refused', at: new Date().toISOString(), reason, ...locator(table) };
  }

  async function recordOutcome({ messages, decision, action, opponentWaitUpdate }, captureStatus, liveEvents) {
    if (!record || journalFailed) return;
    const records = captureStatus ? [captureStatus] : [];
    for (const event of liveEvents) records.push(timelineJournalEntry(event));
    for (const observation of messages) if (observation.type !== 'table') records.push({ type: 'observation', observation });
    if (opponentWaitUpdate) records.push({ type: 'opponent-waits', report: opponentWaitUpdate });
    if (decision) {
      const id = JSON.stringify([decision.runId, decision.roundId, decision.turnId, decision.strategyVersion,
        decision.strategyMode, decision.recommendedSlotId]);
      if (id !== lastRecordedDecision) {
        records.push({ type: 'decision', decision });
        lastRecordedDecision = id;
      }
    }
    if (action?.performed) records.push({ type: 'action', action });
    else if (action?.intentId) records.push({ type: 'action-outcome', action });
    else {
      const refusal = preIntentRefusal(action, messages.at(-1));
      if (refusal) records.push(refusal);
    }
    await writeJournal(records);
  }

  async function reselect(id) {
    const request = { id, cancel: new AbortController() };
    const signal = AbortSignal.any([request.cancel.signal, abort.signal]);
    const stillOwnsSelection = () => selection === request && controller === id && !signal.aborted;
    selection = request;
    const cleared = invalidate('selecting');
    selectionNotice = null;
    request.task = (async () => {
      // Finish any request already handed to Windows before opening a selection overlay.
      await activeTick?.catch(() => {});
      await cleared;
      if (!stillOwnsSelection()) return;
      const target = await selectTarget({ signal });
      if (!stillOwnsSelection()) return;
      if (!target) {
        selectionNotice = 'cancelled';
        await writeJournal([{ type: 'target-selection', at: new Date().toISOString(), status: 'cancelled' }]);
        return;
      }
      const replacement = openTarget(target, live.strategyStatus().requestedStyle);
      live.close();
      live = replacement;
      const before = timeline.latest();
      timeline.target();
      await writeJournal([{ type: 'target-selection', at: new Date().toISOString(), status: 'selected', target },
        ...timeline.read(before).events.map(timelineJournalEntry)]);
      lastResult = null;
      lastAction = null;
      paused = false;
      selectionNotice = 'selected';
    })();
    publish();
    try {
      await request.task;
    } catch (error) {
      if (stillOwnsSelection()) {
        selectionNotice = 'failed';
        await writeJournal([{ type: 'target-selection', at: new Date().toISOString(), status: 'failed', reason: error.message }]);
      }
    } finally {
      if (selection === request) {
        selection = null;
        if (!abort.signal.aborted) {
          invalidate(controller ? paused ? 'paused' : 'starting' : 'waiting');
          publish();
        }
      }
    }
  }

  async function monitor() {
    while (!abort.signal.aborted) {
      if (controller && performance.now() - lastHeartbeat > leaseMs)
        release(controller, viewers.get(controller).response, 'waiting');
      if (controller && !paused && !selection) {
        const version = generation;
        try {
          activeTick = live.tick();
          const outcome = await activeTick;
          const table = outcome.messages.at(-1);
          const before = timeline.latest();
          let captureStatus = null;
          if (outcome.action?.reason === 'action-journal-unavailable') failJournal();
          if (generation === version && !abort.signal.aborted) {
            timeline.observe(outcome.messages, outcome.blocked);
            if (outcome.blocked) {
              invalidate('blocked');
              current = { blocked: outcome.blocked };
              captureStatus = captureTransition('blocked', outcome.blocked, table);
            } else {
              const { frame, messages, decision, action } = outcome;
              const index = previewIndex++;
              previews.set(index, { frame, bitmap: null });
              if (previews.size > 3) previews.delete(previews.keys().next().value);
              current = { preview: { index, width: frame.width, height: frame.height }, table,
                foreground: frame.geometry.foreground, decision, refusal: action?.reason ?? null,
                boardEvidence: summarizeBoardEvidence(table?.state),
                opponentWaits: table?.state?.observation === 'table' ? outcome.opponentWaits ?? null : null };
              status = 'live';
              captureStatus = captureTransition(status, null, table, frame.geometry.foreground,
                { profile: outcome.recognitionProfile ?? null, width: frame.width, height: frame.height });
              if (action?.performed) lastAction = action;
              for (const event of messages.filter(event => event.type === 'settlement')) lastResult = event.settlement;
            }
            publish();
          }
          await recordOutcome(outcome, captureStatus, timeline.read(before).events);
        } catch (error) {
          if (!abort.signal.aborted && generation === version) {
            const reason = error instanceof Error ? error.message : 'capture-tick-failed';
            invalidate('blocked');
            current = { blocked: reason };
            const before = timeline.latest();
            timeline.observe([], reason);
            publish();
            const captureStatus = captureTransition('blocked', reason);
            const records = timeline.read(before).events.map(timelineJournalEntry);
            if (captureStatus) records.unshift(captureStatus);
            await writeJournal(records);
          }
        } finally {
          activeTick = null;
        }
      }
      await setTimeout(110, undefined, { signal: abort.signal }).catch(() => {});
    }
  }

  function send(response, code, payload, type = 'application/json; charset=utf-8') {
    response.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' }).end(payload);
  }

  function json(response, code, value) {
    send(response, code, JSON.stringify(value));
  }

  let origin;
  const server = createServer(async (request, response) => {
    response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'");
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    try {
      if (request.headers.host !== new URL(origin).host) return json(response, 403, { error: 'local-origin-required' });
      const url = new URL(request.url, origin);
      if (url.pathname.startsWith('/board/')) {
        const path = url.pathname.slice('/board/'.length);
        if (request.method === 'GET' && Object.hasOwn(boardAssets, path)) {
          response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'");
          const { body, mime } = boardAssets[path];
          return send(response, 200, body, mime);
        }
        const index = /^frame\/([0-9]+)\.bmp$/u.exec(path)?.[1];
        if (request.method === 'GET' && index !== undefined) {
          const preview = previews.get(Number(index));
          if (!preview) return json(response, 404, { error: 'expired' });
          preview.bitmap ??= boardDisplayBitmap(preview.frame);
          return send(response, 200, preview.bitmap, 'image/bmp');
        }
      }
      if (request.method === 'GET' && Object.hasOwn(staticFiles, url.pathname)) {
        const [file, type] = staticFiles[url.pathname];
        return send(response, 200, await readFile(new URL(file, assets)), type);
      }
      if (['/layout', '/board/layout'].includes(url.pathname) && ['GET', 'POST'].includes(request.method)) {
        if (request.method === 'POST') {
          if (request.headers.origin !== origin) return json(response, 403, { error: 'local-origin-required' });
          if (request.headers['content-type'] !== 'application/json') return json(response, 415, { error: 'json-required' });
        }
        return url.pathname === '/board/layout'
          ? await servePanelLayout(request, response, boardLayoutStore, { surface: 'board-display' })
          : await servePanelLayout(request, response, layoutStore);
      }
      if (request.method === 'GET' && url.pathname === '/config') return json(response, 200, {
        key, leaseMs, canReselect: typeof selectTarget === 'function',
        strategy: { profileVersion: profile.version, styles },
      });
      if (request.method === 'GET' && url.pathname === '/events') {
        if (url.searchParams.get('key') !== key) return json(response, 403, { error: 'viewer-authentication' });
        const cursor = url.searchParams.get('after') ?? '';
        if (!/^\d+$/u.test(cursor) || !Number.isSafeInteger(Number(cursor)) || Number(cursor) > timeline.latest()) {
          return json(response, 400, { error: 'invalid-event-cursor' });
        }
        return json(response, 200, timeline.read(Number(cursor)));
      }
      if (request.method === 'GET' && url.pathname.startsWith('/preview/')) {
        const preview = previews.get(Number(url.pathname.slice('/preview/'.length)));
        return preview ? send(response, 200, Buffer.from(preview.frame.data.buffer, preview.frame.data.byteOffset,
          preview.frame.data.byteLength), 'application/octet-stream') : json(response, 404, { error: 'expired' });
      }
      if (url.pathname !== '/stream' && url.pathname !== '/control') return json(response, 404, { error: 'unknown-resource' });
      const id = url.searchParams.get('id');
      if (url.searchParams.get('key') !== key || !validViewer(id)) return json(response, 403, { error: 'viewer-authentication' });
      if (request.method === 'GET' && url.pathname === '/stream') {
        if (viewers.size >= 8 || viewers.has(id)) return json(response, 409, { error: 'viewer-already-connected' });
        response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'Connection': 'keep-alive' });
        response.flushHeaders();
        const viewer = { response, writeBlocked: false, sentRevision: -1, boardView: url.searchParams.get('view') === 'board' };
        viewers.set(id, viewer);
        if (!controller) {
          controller = id;
          lastHeartbeat = performance.now();
          const style = url.searchParams.get('style');
          if (style !== null && Object.hasOwn(profile.styles, style)) live.setStyle(style);
          invalidate('starting');
        }
        response.once('close', () => release(id, response, 'waiting'));
        response.once('error', () => release(id, response, 'waiting'));
        response.on('drain', () => {
          if (viewers.get(id) !== viewer) return;
          viewer.writeBlocked = false;
          flushViewer(id, viewer);
        });
        publish();
        return;
      }
      if (request.method !== 'POST' || url.pathname !== '/control' || request.headers.origin !== origin ||
          !viewers.has(id) || id !== controller) return json(response, 403, { error: 'controller-origin-required' });
      let body = '';
      for await (const chunk of request) {
        body += chunk;
        if (body.length > 512) return json(response, 413, { error: 'oversized-control-message' });
      }
      if (id !== controller || !viewers.has(id)) return json(response, 409, { error: 'controller-released' });
      const { command, enabled, value } = JSON.parse(body);
      lastHeartbeat = performance.now();
      if (selection && command !== 'release' && command !== 'heartbeat') {
        return json(response, 409, { error: 'target-selection-in-progress' });
      }
      const table = current?.table;
      const recordControl = details => writeJournal([{ type: 'control', at: new Date().toISOString(), command,
        ...details, ...locator(table) }]);
      if (command === 'release') release(id, viewers.get(id).response, 'waiting');
      else if (command === 'select-target' && typeof selectTarget === 'function') {
        await Promise.all([reselect(id), recordControl()]);
      } else if (command === 'pause' && typeof enabled === 'boolean') {
        paused = enabled;
        invalidate(paused ? 'paused' : 'starting');
        await recordControl({ enabled });
      } else if (command === 'auto' && typeof enabled === 'boolean') {
        if (enabled && journalFailed) return json(response, 409, { error: 'action-journal-unavailable' });
        if (enabled && (paused || status !== 'live')) return json(response, 409, { error: 'capture-not-live' });
        setArmed(enabled);
        await recordControl({ enabled });
      } else if (command === 'click-mode' && (value === 'window' || value === 'pointer')) {
        setArmed(false);
        live.setClickMode(value);
        clickMode = value;
        await recordControl({ clickMode });
      } else if (command === 'overlay' && typeof enabled === 'boolean') {
        if (enabled && (paused || status !== 'live')) return json(response, 409, { error: 'capture-not-live' });
        invalidate(paused ? 'paused' : 'starting');
        await live.setOverlayEnabled(enabled);
        await recordControl({ enabled });
      } else if (command === 'mode' && (value === 'offense' || value === 'defense')) {
        live.setMode(value);
        invalidate(paused ? 'paused' : 'starting');
        await recordControl({ mode: value });
      } else if (command === 'style' && typeof value === 'string' && Object.hasOwn(profile.styles, value)) {
        live.setStyle(value);
        invalidate(paused ? 'paused' : 'starting');
        await recordControl({ style: value });
      } else if (command !== 'heartbeat') return json(response, 400, { error: 'unknown-control' });
      if (response.destroyed || abort.signal.aborted) return;
      publish();
      return json(response, 200, snapshot(id));
    } catch {
      if (!response.headersSent) json(response, 400, { error: 'invalid-request' });
      else response.end();
    }
  });

  try {
    await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
  } catch (error) {
    live.close();
    throw error;
  }
  origin = `http://127.0.0.1:${server.address().port}`;
  const running = monitor();

  return Object.freeze({
    url: origin + '/',
    boardUrl: origin + '/board/',
    async close() {
      const selecting = selection?.task;
      abort.abort();
      invalidate('closed');
      live.close();
      for (const [id, viewer] of viewers) release(id, viewer.response, 'closed');
      const closed = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      await closed;
      await running;
      await selecting?.catch(() => {});
    },
  });
}
