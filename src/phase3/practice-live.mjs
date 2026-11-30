import { randomUUID } from 'node:crypto';
import { phaseTwoAdviceDeadline } from '../phase2/phase2-contract.mjs';
import { createStrategyRuntime, DEFAULT_STRATEGY_PROFILE } from '../phase2/phase2-strategy.mjs';
import { createPhaseTwoVision } from '../phase2/phase2-vision.mjs';
import { pickWindowsNativeSlot } from '../phase2/windows-live.mjs';
import { createWindowsWindowSource } from '../phase2/windows-source.mjs';
import { createPracticeActionRunner } from './practice-actions.mjs';
import { createPracticeObservationReader } from './practice-observation.mjs';

const menuAction = { menu: 'play', start: 'start', settlement: 'next-round' };
const responses = new Set(['claim', 'variants', 'win-choice']);

function defaultControl(view) {
  const enabled = view.controls.filter(control => control.state === 'enabled' && control.clickPoint);
  const desired = menuAction[view.family] ?? (responses.has(view.family)
    ? enabled.some(control => control.action === 'hu') ? 'hu' : 'pass' : null);
  const candidates = enabled.filter(control => control.action === desired);
  return candidates.length === 1 ? candidates[0] : null;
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

export function createPracticeWindowLive({ handle, region, processId, layout, profile = DEFAULT_STRATEGY_PROFILE,
  observe = createPracticeObservationReader(), now = () => performance.now(), worker, recordActionIntent } = {}) {
  const source = createWindowsWindowSource({ handle, region, processId, layout, now, worker,
    recordActionIntent, practiceControls: true });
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
        const control = defaultControl(view);
        const slot = pickWindowsNativeSlot(table, decision);
        const scope = { runId, matchId, roundId: table.roundId ?? 'opening', turnId: table.turnId ?? 'control' };
        const intent = control ? { ...scope, action: control.action,
          bounds: [control.bounds.x, control.bounds.y, control.bounds.width, control.bounds.height],
          deadlineAtMs: screenState.seenAtMs + 5000 }
          : slot && now() < deadline ? { ...scope, action: 'discard', tile: slot.tile, bounds: slot.bounds,
            deadlineAtMs: deadline } : null;
        const action = await input.tick(frame, screen, intent);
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
