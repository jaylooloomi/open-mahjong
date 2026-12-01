import { randomUUID } from 'node:crypto';
import { phaseTwoAdviceDeadline } from '../phase2/phase2-contract.mjs';
import { createStrategyRuntime, DEFAULT_STRATEGY_PROFILE } from '../phase2/phase2-strategy.mjs';
import { createPhaseTwoVision } from '../phase2/phase2-vision.mjs';
import { pickWindowsNativeSlot } from '../phase2/windows-live.mjs';
import { createWindowsWindowSource, isWindowsCaptureRegion } from '../phase2/windows-source.mjs';
import { listWindowsTargets } from '../phase2/windows-target-selection.mjs';
import { createPracticeActionRunner } from './practice-actions.mjs';
import { readPracticeActiveSeat } from './practice-board.mjs';
import { createPracticeObservationReader } from './practice-observation.mjs';
import { practiceControlGuardRegions, practiceDiscardGuardRegions } from './practice-pixel-guard.mjs';
import { locateSimulatorBoard } from './simulator-controls.mjs';

const menuAction = { menu: 'play', start: 'start', settlement: 'next-round' };
const responses = new Set(['claim', 'variants', 'win-choice']);
const staticControls = new Set(['play', 'start']);

function defaultControl(view) {
  const enabled = view.controls.filter(control => control.state === 'enabled' && control.clickPoint);
  const desired = menuAction[view.family] ?? (responses.has(view.family)
    ? enabled.some(control => control.action === 'hu') ? 'hu' : 'pass' : null);
  const candidates = enabled.filter(control => control.action === desired);
  return candidates.length === 1 ? candidates[0] : null;
}

function selectExerciseSlot(table, decision, tile) {
  if (!pickWindowsNativeSlot(table, decision)) return null;
  const slots = table.turn.candidateSlots.filter(slot => slot.tile === tile &&
    decision.candidates.some(candidate => candidate.slotId === slot.id && candidate.legal === 'valid'));
  return slots.length === 1 ? slots[0] : null;
}

function screenIdentity(view, table, river) {
  if (!view.board || ['unknown', 'obscured'].includes(view.family)) return null;
  const controls = view.controls.map(({ action, label, state }) => [action, label, state]);
  if (view.family !== 'table') return JSON.stringify([view.family, controls]);
  const rack = table.state.seats[0].hand;
  if (!table.state.activeSeat || river === null || !rack || rack.some(tile => tile === null)) return null;
  // Only known visible details can acknowledge a transition. A missing read
  // or a painted animation must not release a pending click.
  return JSON.stringify([view.family, table.roundId, table.turnId, table.state.activeSeat, rack, river, controls]);
}

export async function findPracticeBoardInWindow(target, region = { x: 0, y: 0, width: target.clientWidth, height: target.clientHeight }) {
  if (region.width < 480 || region.height < 480 || !isWindowsCaptureRegion(region)) return null;
  const options = { handle: target.handle, processId: target.processId, layout: target };
  const source = createWindowsWindowSource({ ...options, region });
  try {
    const frame = await source.capture();
    if (!frame.geometry.foreground) return null;
    const board = locateSimulatorBoard(frame);
    return isWindowsCaptureRegion(board) ? { ...options, region: { ...board, x: region.x + board.x, y: region.y + board.y } } : null;
  } catch (error) {
    if (!['capture-region-occluded', 'window-hidden-or-minimized', 'capture-region-not-on-one-monitor',
      'capture-geometry-changed', 'capture-region-reselection-required'].includes(error.message)) throw error;
    return null;
  } finally {
    source.close();
  }
}

export async function locateWindowsPracticeTarget() {
  const targets = (await listWindowsTargets()).filter(target => /Codex|ChatGPT|Open Mahjong Phase Three/iu.test(target.title));
  for (const target of targets) {
    const located = await findPracticeBoardInWindow(target);
    if (located) return located;
  }
  throw new Error('No fully visible foreground practice table was found in the Codex window.');
}

export function createPracticeWindowLive({ handle, region, processId, layout, profile = DEFAULT_STRATEGY_PROFILE,
  observe = createPracticeObservationReader(), selectControl = defaultControl, exercise,
  now = () => performance.now(), worker, recordActionIntent, onObservation, initialFrameIndex } = {}) {
  const source = createWindowsWindowSource({ handle, region, processId, layout, now, worker,
    recordActionIntent, practiceControls: true, initialFrameIndex });
  const runId = randomUUID();
  const matchId = `practice:${runId}`;
  const vision = createPhaseTwoVision({ runId, mediaId: matchId, matchId });
  const strategy = createStrategyRuntime(profile);
  const input = createPracticeActionRunner(source, { now });
  let openedAtMs = null;
  let lastTimeMs = -1;
  let screenState = { id: null, seenAtMs: null };
  let busy = false;

  return {
    setAutoEnabled: input.setEnabled,
    prepareOverlay: () => source.prepareOverlay(),
    async tick() {
      if (busy) throw new Error('A practice frame is already being processed.');
      busy = true;
      try {
        const frame = await source.capture();
        openedAtMs ??= frame.observedAtMs;
        lastTimeMs = Math.max(frame.observedAtMs - openedAtMs, lastTimeMs + 0.001);
        const { view, river, observation } = observe(frame);
        const events = vision.push({ source: { timeMs: lastTimeMs, frameIndex: frame.frameIndex },
          observedAtMs: frame.observedAtMs, availableAtMs: now(), geometry: frame.geometry, observation });
        for (const event of events) strategy.observe(event);
        const table = events.at(-1);
        const deadline = phaseTwoAdviceDeadline(table);
        const time = now();
        const decision = deadline !== null && time < deadline ? strategy.recommend(table, time) : null;
        const screen = screenIdentity(view, table, river);
        if (screen !== screenState.id) screenState = { id: screen, seenAtMs: frame.observedAtMs };
        const plan = exercise?.select(view, frame, selectControl);
        const selection = plan ? plan.control : selectControl(view);
        const control = view.controls.includes(selection) && selection.state === 'enabled' ? selection : null;
        const point = control?.clickPoint;
        const controlGuard = point && !staticControls.has(control.action) && view.board
          ? practiceControlGuardRegions(view.board, [control.bounds.x, control.bounds.y, control.bounds.width, control.bounds.height],
            readPracticeActiveSeat({ width: frame.width, height: frame.height, rgb: frame.data }, view.board)) : null;
        const slot = plan?.discardTile ? selectExerciseSlot(table, decision, plan.discardTile)
          : !plan || plan.allowDiscard ? pickWindowsNativeSlot(table, decision) : null;
        const scope = { runId, matchId, roundId: table.roundId ?? 'opening', turnId: table.turnId ?? 'control' };
        const intent = point ? { ...scope, action: control.action, bounds: [point.x, point.y, 1, 1],
          deadlineAtMs: screenState.seenAtMs + 5000, guardRegions: controlGuard ?? undefined }
          : slot && now() < deadline ? { ...scope, action: 'discard', tile: slot.tile, bounds: slot.bounds,
            deadlineAtMs: deadline, guardRegions: practiceDiscardGuardRegions(view.board, slot.bounds) ?? undefined } : null;
        await onObservation?.({ frame, view, river, events, table, decision, intent }, source);
        const action = await input.tick(frame, screen, intent);
        if (plan) exercise.recordDispatch({ plan, frame, intent, action });
        return { frame, view, river, events, table, decision, intent, action };
      } catch (error) {
        input.setEnabled(false);
        throw error;
      } finally {
        busy = false;
      }
    },
    close() {
      input.setEnabled(false);
      source.close();
    },
  };
}
