import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const script = fileURLToPath(import.meta.url);
const repo = fileURLToPath(new URL('../', import.meta.url));
const simulator = new URL('../simulator/majiang-taiwan/src/', import.meta.url);
const cases = [
  { seed: 12345, purpose: 'calibration' },
  { seed: 11427, purpose: 'calibration' },
  { seed: 34, purpose: 'calibration' },
  { seed: 18673, purpose: 'holdout' },
];
const settings = {
  RULES: 'Taiwan Classical', TURN_DIRECTION: 'counterclockwise', BOT_PLAY: false,
  BOT_CHICKEN_THRESHOLD: 1, PLAY_INTERVAL: 0, BOT_DELAY_BEFORE_DISCARD_ENDS: 0,
  CLAIM_INTERVAL: 2000, HAND_INTERVAL: 1, PAUSE_ON_BLUR: false,
  SHOW_BOT_SUGGESTION: false, USE_SOUND: false, WALL_HACK: '', FORCE_DRAW: false,
};

// GameTile is a custom element. Reproduce only the attribute lifecycle
// expected by the engine. No screenshot, runtime, or matcher imports here.
class EngineElement {
  attributes = new Map();
  classes = new Set();
  classList = {
    add: (...name) => name.forEach(value => this.classes.add(value)),
    remove: (...name) => name.forEach(value => this.classes.delete(value)),
    contains: name => this.classes.has(name),
  };

  querySelector() { return new EngineElement(); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  setAttribute(name, value) { this.changeAttribute(name, String(value)); }
  removeAttribute(name) { this.changeAttribute(name, null); }

  changeAttribute(name, value) {
    const previous = this.getAttribute(name);
    if (value === null) this.attributes.delete(name);
    else this.attributes.set(name, value);
    if (this.constructor.observedAttributes?.includes(name)) {
      this.attributeChangedCallback(name, previous, value);
    }
  }
}

function createEngineEnvironment(seed) {
  globalThis.HTMLElement = EngineElement;
  globalThis.Image = class Image {};
  globalThis.customElements = { define() {} };
  globalThis.document = {
    body: new EngineElement(), documentElement: { dataset: {} },
    createElement: () => new EngineElement(), querySelector: () => new EngineElement(), querySelectorAll: () => [],
  };
  globalThis.window = new EventTarget();
  globalThis.localStorage = { getItem: () => null };
  globalThis.location = { search: `?seed=${seed}` };
  console.log = console.debug = () => {};
}

const faceOf = tile => tile.getTileFace();

async function runEngineCase(seed) {
  createEngineEnvironment(seed);
  const modules = [
    'config.js', 'js/core/game/game.js', 'js/core/players/bot.js', 'js/core/players/human.js',
    'js/core/players/ui/client-ui.js', 'js/page/modal/modal.js',
  ];
  const [{ config, CLAIM }, { Game }, { BotPlayer }, { HumanPlayer }, { ClientUI }, { modal }] =
    await Promise.all(modules.map(path => import(new URL(path, simulator))));
  Object.assign(config, settings);

  const players = Array.from({ length: 4 }, (_, seat) => new BotPlayer(seat));
  const own = Object.setPrototypeOf(players[0], HumanPlayer.prototype);
  const game = new Game(players);
  const result = Promise.withResolvers();
  const events = [];
  const steps = [];
  const tileIds = new WeakMap();
  const choiceCounts = new Map();
  const visibleRack = [];
  let nextTileId = 1;
  let handDealt = false;
  let visibleLatest;
  let activeSeat = null;
  let initial;
  let settlement;

  function tileRecord(tile, reveal = true) {
    if (!tileIds.has(tile)) tileIds.set(tile, nextTileId++);
    return { tileId: tileIds.get(tile), face: reveal ? faceOf(tile) : null };
  }

  function publicState() {
    const locked = new Set(players.flatMap(player => player.locked.flat()));
    const drawn = game.latestOwnDraw.get(own)?.tile;
    const engineRack = new Set(own.getAvailableTiles());
    assert.ok(visibleRack.length === engineRack.size && visibleRack.every(tile => engineRack.has(tile)),
      `seed ${seed}: rack disagrees with the engine hand`);
    return {
      ownRack: visibleRack.map((tile, slot) => ({ ...tileRecord(tile), slot, latest: tile === visibleLatest, drawn: tile === drawn })),
      seats: players.map(player => ({
        seat: player.id, wind: player.wind, bonus: [...player.bonus],
        river: player.discards.filter(tile => tile && !tile.exception && !locked.has(tile)).map(tile => tileRecord(tile)),
        melds: player.locked.map(group => group.map(tile => tileRecord(tile, player === own || !tile.isConcealed()))),
      })),
      activeSeat,
      remaining: game.wall.remaining,
    };
  }

  function decision(kind, actions, selected, extra = {}) {
    assert.ok(actions.includes(selected), `seed ${seed}: selected action was outside the ${kind} choices`);
    const round = game.totalPlays || 1;
    const turn = game.counter ?? 0;
    const turnKey = `${round}:${turn}`;
    const step = (choiceCounts.get(turnKey) ?? 0) + 1;
    choiceCounts.set(turnKey, step);
    steps.push({ id: `r${round}-t${turn}-s${step}`, round, turn, step, seat: 0, kind,
      afterEvent: events.length, actions, selected, state: publicState(), ...extra });
  }

  function publish(detail) {
    events.push({ seq: events.length + 1, ...structuredClone(detail) });
  }

  window.addEventListener('majiang:game-event', ({ detail }) => {
    const tile = detail.type === 'discard' && game.discard;
    publish(tile ? { ...detail, details: { ...detail.details, tileId: tileRecord(tile).tileId } } : detail);
  });

  // Use actual client legality and labels for reaction choices without invoking DOM UI.
  const optionReader = Object.assign(Object.create(ClientUI.prototype), {
    player: own,
    getSingleTileFromHand: face => own.getAvailableTiles().find(tile => faceOf(tile) === face),
  });
  const claimKinds = { [CLAIM.IGNORE]: 'pass', [CLAIM.CHOW1]: 'chow', [CLAIM.CHOW2]: 'chow', [CLAIM.CHOW3]: 'chow',
    [CLAIM.PUNG]: 'pong', [CLAIM.KONG]: 'kong', [CLAIM.WIN]: 'ron' };
  const pass = { kind: 'pass', label: '過', claim: CLAIM.IGNORE };
  const sortRack = () => visibleRack.sort((a, b) =>
    Number(a === visibleLatest) - Number(b === visibleLatest) || faceOf(a) - faceOf(b));
  const ui = {
    reset() {
      visibleRack.length = 0;
      handDealt = false;
      visibleLatest = undefined;
    },
    append(tile) {
      const inRack = !tile.isBonus() && !tile.isLocked();
      visibleLatest = handDealt && inRack ? tile : undefined;
      if (inRack) visibleRack.push(tile);
      if (!visibleLatest) sortRack();
    },
    remove(tile) {
      const slot = visibleRack.indexOf(tile);
      if (slot !== -1) visibleRack.splice(slot, 1);
      if (tile === visibleLatest) visibleLatest = undefined;
    },
    lockClaim() {
      visibleLatest = undefined;
      sortRack();
    },
    meldKong() { sortRack(); },
    activate(seat) {
      activeSeat = seat;
      if (seat !== own.id) visibleLatest = undefined;
    },
    playerDiscarded(player) {
      if (player !== own) return;
      visibleLatest = undefined;
      sortRack();
    },
    handWillStart(_redraw, choose) {
      // Initial deal tiles are sorted together. Live draws append at the right.
      handDealt = true;
      initial = publicState();
      const ready = { kind: 'start-hand', label: '開始' };
      decision('start-hand', [ready], ready);
      choose();
    },
    listenForDiscard(choose, suggestions, claim, { readyDiscards, skipWinPrompt = false }) {
      if (claim?.claimtype === CLAIM.WIN) return choose();
      if (!skipWinPrompt && own.canWinOnOwnTurn()) return this.askForWinConfirmation(choose);
      const state = publicState();
      const bank = own.getAvailableTiles();
      const byId = new Map(bank.map(tile => [tileRecord(tile).tileId, tile]));
      const actions = state.ownRack.filter(slot => own.canDiscardTile(byId.get(slot.tileId))).map(slot => ({ kind: 'discard', ...slot }));
      assert.ok(actions.length, `seed ${seed}: no legal discard for turn ${game.counter}`);
      const suggestedIds = new Set((suggestions ?? []).filter(Boolean).map(tile => tileRecord(tile).tileId));
      const selected = actions.find(action => suggestedIds.has(action.tileId)) ?? actions[0];
      const legalActions = [...actions,
        ...actions.filter(action => readyDiscards?.has(action.face)).map(action => ({ ...action, kind: 'declare-ready', label: '聽牌',
          waits: readyDiscards.get(action.face).waits })),
        ...own.ownKongOptions().map(option => ({ kind: option.concealed ? 'concealed-kong' : 'added-kong',
          label: '槓', face: option.face, tileIds: option.tiles.map(tile => tileRecord(tile).tileId) })),
      ];
      decision('discard', legalActions, selected);
      choose(byId.get(selected.tileId));
    },
    askForWinConfirmation(choose) {
      const win = { kind: 'self-draw', label: own.lastClaim ? '胡' : '自摸' };
      const decline = { ...pass, label: own.declaredReady ? '過' : '不，我還能更大...' };
      decision('self-draw', [win, decline], win);
      own.selfdraw = !own.lastClaim;
      choose(undefined);
    },
    listenForClaim(from, tile, _suggestion, choose, interrupt, legalMelds) {
      interrupt();
      const groups = optionReader.discardClaimOptions(tile, legalMelds);
      const legalActions = groups.flatMap(group => group.options.map(option => ({
        kind: claimKinds[group.win ? CLAIM.WIN : option.value],
        claim: group.win ? CLAIM.WIN : option.value,
        label: group.label,
        optionLabel: option.label,
        ...(group.win && { winType: option.value }),
        ...(option.sequence && { sequence: option.sequence }),
      })));
      const selected = legalActions.find(action => action.kind === 'ron') ?? pass;
      if (legalActions.length) decision('claim', [...legalActions, pass], selected, { from, incoming: tileRecord(tile) });
      choose({ claimtype: selected.claim, ...(selected.winType && { wintype: selected.winType }) });
    },
    spawnKongRobDialog(from, tiles, _remaining, _suggestion, choose) {
      const tile = tiles[0];
      const wins = from === 0 ? [] : optionReader.discardWinOptions(tile);
      if (!wins.length) return choose();
      const actions = wins.map(option => ({ kind: 'rob-kong', label: '胡', optionLabel: option.label,
        claim: CLAIM.WIN, winType: option.value }));
      const selected = actions[0];
      decision('rob-kong', [...actions, pass], selected, { from, incoming: tileRecord(tile) });
      choose({ from, tile: faceOf(tile), claimtype: selected.claim, wintype: selected.winType });
    },
  };
  own.ui = new Proxy(ui, { get: (target, key) => target[key] ?? (() => {}) });

  // Hold at the first settlement. All play and scoring up to it use the actual engine.
  const end = (kind, details) => {
    settlement = { kind, ...details, next: { label: '打下一局' } };
    result.resolve();
  };
  modal.setScores = (_hand, _rules, _scores, adjustments, _next, scored) => end('win', { scored, adjustments });
  modal.gameplayChoice = heading => {
    if (heading === '流局') end('draw', { remaining: game.wall.remaining });
    else result.reject(new Error(`seed ${seed}: unexpected modal ${heading}`));
  };
  const play = game.play.bind(game);
  game.play = (...args) => play(...args).catch(result.reject);
  const startHand = game.startHand.bind(game);
  game.startHand = (...args) => startHand(...args).catch(result.reject);
  const timeout = setTimeout(() => result.reject(new Error(`seed ${seed}: the hand did not reach settlement`)), 20_000);
  try {
    await game.startGame(() => result.reject(new Error(`seed ${seed}: finished past first settlement`)));
    await result.promise;
  } finally {
    clearTimeout(timeout);
  }

  const roundEvents = events.filter(event => event.type === (settlement.kind === 'win' ? 'round.win' : 'round.draw'));
  assert.equal(roundEvents.length, 1, `seed ${seed}: no single verified round outcome`);
  assert.ok(initial?.ownRack.length >= 16 && events[0]?.type === 'round.start');
  const ownDiscards = new Set(events.filter(event => event.type === 'discard' && event.details.seat === 0).map(event => event.seq));
  for (const step of steps) {
    const selected = step.selected;
    const sameTurn = events.filter(event => event.seq > step.afterEvent && event.round === step.round && event.turn === step.turn);
    const ack = selected.kind === 'start-hand' ? events.find(event => event.type === 'turn.start') :
      selected.kind === 'discard' ? sameTurn.find(event => event.type === 'discard' && event.details.seat === 0 &&
        event.details.tileId === selected.tileId && event.details.face === selected.face) :
      step.kind === 'claim' ? sameTurn.find(event => event.type === 'claim.responses' &&
        event.details.actions.some(action => action.seat === 0 && action.claim === selected.claim)) :
      roundEvents.find(event => event.seq > step.afterEvent && event.details.winner === 0);
    assert.ok(ack, `seed ${seed}: no engine acknowledgement for ${step.id} ${selected.kind}`);
    step.ackEvent = ack.seq;
    if (selected.kind === 'discard') assert.ok(ownDiscards.delete(ack.seq), `seed ${seed}: duplicated acknowledgement ${ack.seq}`);
    if (step.kind === 'claim' && selected.kind !== 'pass') {
      const effect = sameTurn.find(event => event.type === 'claim.awarded' && event.seq > ack.seq);
      step.awarded = effect?.details.claimant === 0 ? effect.seq : null;
    }
  }
  assert.equal(ownDiscards.size, 0, `seed ${seed}: engine produced a discard without a benchmark decision`);
  return { initial, steps, events, settlement };
}

function runWorker(seed) {
  const result = spawnSync(process.execPath, [script, '--engine-case', String(seed)], {
    encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 28_000,
  });
  if (result.error || result.status !== 0) {
    throw new Error(`seed ${seed}: the engine case failed. ${result.error?.message ?? result.stderr}`);
  }
  return JSON.parse(result.stdout);
}

async function simulatorDigest() {
  const hash = createHash('sha256');
  async function hashDirectory(directory, prefix = '') {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name < b.name ? -1 : Number(a.name > b.name))) {
      const relative = `${prefix}${entry.name}`;
      if (entry.isDirectory()) await hashDirectory(new URL(`${entry.name}/`, directory), `${relative}/`);
      else if (entry.name.endsWith('.js')) {
        hash.update(`${relative}\0`);
        hash.update((await readFile(new URL(entry.name, directory), 'utf8')).replaceAll('\r\n', '\n'));
        hash.update('\0');
      }
    }
  }
  await hashDirectory(simulator);
  return hash.digest('hex');
}

export async function createPracticeBaseline(outputDirectory, { holdout = cases.at(-1).seed, seeds } = {}) {
  assert.ok(Number.isInteger(holdout) && holdout > 0 && holdout < 2147483647 &&
    !cases.some(item => item.purpose === 'calibration' && item.seed === holdout), 'Holdout must be a separate positive seed.');
  const output = resolve(outputDirectory);
  const summaryFile = resolve(output, 'summary.json');
  await mkdir(output, { recursive: true });
  try {
    const selected = seeds ? seeds.map(seed => ({ seed, purpose: 'holdout' })) : cases;
    assert.ok(selected.length && new Set(selected.map(item => item.seed)).size === selected.length &&
      selected.every(({ seed }) => Number.isInteger(seed) && seed > 0 && seed < 2147483647), 'Invalid seed list.');
    const results = selected.map(({ seed: originalSeed, purpose }) => {
      const seed = !seeds && purpose === 'holdout' ? holdout : originalSeed;
      const first = runWorker(seed);
      const repeat = runWorker(seed);
      assert.deepEqual(first, repeat, `seed ${seed}: engine case did not replay deterministically`);
      assert.ok(first.steps.filter(step => step.kind === 'discard').length >= 2,
        `seed ${seed}: complete baseline must provide repeated human turns`);
      return { seed, purpose, repetitions: 2,
        digest: createHash('sha256').update(JSON.stringify(first)).digest('hex'), ...first };
    });
    const sourceDigest = await simulatorDigest();
    const outcome = {
      schemaVersion: 1, sourceDigest, clock: 'engine-order-only', settings,
      policy: 'simulator-suggestion-discard-accept-win-pass-melds', cases: results,
    };
    const oracleFile = resolve(output, 'practice.oracle.json');
    const oracle = `${JSON.stringify(outcome, null, 2)}\n`;
    await writeFile(oracleFile, oracle, 'utf8');
    const summaries = results.map(value => ({ seed: value.seed, purpose: value.purpose, repetitions: value.repetitions,
      digest: value.digest, decisionWindows: value.steps.length, engineEvents: value.events.length,
      discards: value.events.filter(event => event.type === 'discard').length,
      turns: value.events.filter(event => event.type === 'turn.start').length, settlement: value.settlement.kind }));
    const summary = { check: 'P3-01', passed: true, oracleFile, oracleDigest: createHash('sha256').update(oracle).digest('hex'), cases: summaries };
    await writeFile(summaryFile, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
    return summary;
  } catch (error) {
    await writeFile(summaryFile, `${JSON.stringify({ check: 'P3-01', passed: false, error: error.message }, null, 2)}\n`, 'utf8');
    throw error;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const { values } = parseArgs({ options: { output: { type: 'string' }, 'engine-case': { type: 'string' }, holdout: { type: 'string' },
    seed: { type: 'string', multiple: true } } });
  if (values['engine-case']) {
    const seed = Number(values['engine-case']);
    assert.ok(Number.isInteger(seed) && seed > 0 && seed < 2147483647, 'Seed must be a positive Park–Miller integer');
    process.stdout.write(JSON.stringify(await runEngineCase(seed)));
  } else {
    const summary = await createPracticeBaseline(values.output ?? resolve(repo, 'output', 'phase3-practice-baseline'),
      { holdout: values.holdout === undefined ? undefined : Number(values.holdout), seeds: values.seed?.map(Number) });
    console.log(JSON.stringify(summary, null, 2));
  }
}
