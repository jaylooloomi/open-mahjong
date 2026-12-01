import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openWindowsEventJournal } from '../src/phase2/windows-event-journal.mjs';
import { createWindowsWindowSource } from '../src/phase2/windows-source.mjs';

const region = { x: 6, y: 7, width: 10, height: 12 };
const rgb = Buffer.alloc(region.width * region.height * 3, 23);
const digest = createHash('sha256').update(rgb).digest('base64');
const clickEvidence = { runId: 'run', matchId: 'match', roundId: 'round', turnId: 'turn',
  tile: '6m', bounds: [2, 4, 3, 5], deadlineAtMs: 2500 };

test('the file journal preserves concurrent record order and drains writes before closing', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'open-mahjong-journal-'));
  const path = join(directory, 'events.ndjson');
  const journal = await openWindowsEventJournal(path);
  try {
    const entries = [{ type: 'control' }, { type: 'action-intent' }, { type: 'action-outcome' }];
    await Promise.all([
      journal.record(entries.slice(0, 1)),
      journal.record(entries.slice(1, 2), { durable: true }),
      journal.record(entries.slice(2)),
      journal.close(),
    ]);
    const text = await readFile(path, 'utf8');
    assert.deepEqual(text.trim().split('\n').map(line => JSON.parse(line)), entries);
    await assert.rejects(journal.record([{ type: 'late' }]), /journal is closed/u);
  } finally {
    await journal.close();
    await rm(path, { force: true });
    await rmdir(directory);
  }
});

function deferred() {
  let resolve;
  const promise = new Promise(complete => { resolve = complete; });
  return { promise, resolve };
}

function setup(t, { recordActionIntent, errors = [], practiceControls = false, foreground = true, pixels = rgb,
  finishClick = () => ({ x: -77, y: 106, tickMs: 9050 }) } = {}) {
  let time = 2000;
  const sent = [];
  const worker = {
    async request(command) {
      if (command.op === 'capture') return { tickMs: 9000, rgb: pixels.toString('base64'), geometry: {
        processId: 11, version: 'geometry-1', foreground, width: region.width, height: region.height,
        left: -80, top: 100,
      } };
      assert.equal(command.op, 'click');
      sent.push(command);
      const error = errors.shift();
      if (error) throw new Error(error);
      return finishClick(command);
    },
    close() {},
  };
  const source = createWindowsWindowSource({ handle: 44, processId: 11, region, worker, now: () => time,
    recordActionIntent, practiceControls });
  source.setAutoEnabled(true);
  t.after(() => source.close());
  return { source, sent, advance: ms => { time += ms; } };
}

test('waits for the writer before calling the worker and uses matching intent and native evidence', async t => {
  const durable = deferred();
  const writing = deferred();
  const { source, sent } = setup(t, { recordActionIntent: async intent => {
    writing.resolve(intent);
    await durable.promise;
  } });
  const frame = await source.capture();
  frame.data.fill(0);
  const pending = source.click(frame, clickEvidence);
  const intent = await writing.promise;
  assert.deepEqual(sent, []);
  assert.deepEqual(await source.click(frame, clickEvidence), { performed: false, reason: 'already-clicked' });
  assert.match(intent.intentId, /^[a-f0-9-]{36}$/u);
  assert.deepEqual(intent, {
    intentId: intent.intentId, runId: 'run', matchId: 'match', roundId: 'round', turnId: 'turn',
    tile: '6m', frameIndex: 0, window: { handle: 44, processId: 11, region, geometryVersion: 'geometry-1' },
    bounds: [2, 4, 3, 5], clientPoint: { x: 3, y: 6 }, screenPoint: { x: -77, y: 106 },
    rgbSha256Base64: digest, untilTickMs: 9300,
  });
  intent.window.region.x = 999;
  intent.clientPoint.x = 999;
  durable.resolve();
  assert.deepEqual(await pending, { performed: true, runId: 'run', matchId: 'match', roundId: 'round', turnId: 'turn',
    tile: '6m', frameIndex: 0, geometryVersion: 'geometry-1', screenPoint: { x: -77, y: 106 }, tickMs: 9050,
    intentId: intent.intentId, inputStatus: 'sent' });
  assert.deepEqual(sent, [{ op: 'click', handle: 44, region, processId: 11, version: 'geometry-1',
    x: 3, y: 6, digest, until: 9300 }]);
});

test('a failed write cannot send input or reuse the same evidence, but a later frame can retry', async t => {
  let writes = 0;
  const { source, sent } = setup(t, { recordActionIntent: async () => {
    if (++writes === 1) throw new Error('disk sync failed');
  } });
  const frame = await source.capture();
  assert.deepEqual(await source.click(frame, clickEvidence), { performed: false, reason: 'action-journal-unavailable' });
  assert.deepEqual(await source.click(frame, clickEvidence), { performed: false, reason: 'new-frame-required' });
  assert.equal(writes, 1);
  assert.deepEqual(sent, []);
  assert.equal((await source.click(await source.capture(), clickEvidence)).inputStatus, 'sent');
  assert.equal(sent.length, 1);
});

test('writer latency never extends a deadline or sends a revoked or superseded action', async t => {
  const scenarios = [
    ['frame age', ({ advance }) => advance(300), 2500, 'click-deadline-passed'],
    ['turn deadline', ({ advance }) => advance(200), 2200, 'click-deadline-passed'],
    ['auto toggled', ({ source }) => { source.setAutoEnabled(false); source.setAutoEnabled(true); }, 2500, 'cancelled'],
    ['frame superseded', ({ source }) => source.capture(), 2500, 'cancelled'],
    ['source closed', ({ source }) => source.close(), 2500, 'cancelled'],
  ];
  for (const [name, interrupt, deadlineAtMs, reason] of scenarios) await t.test(name, async t => {
    const writing = deferred();
    const durable = deferred();
    const fixture = setup(t, { recordActionIntent: async intent => { writing.resolve(intent); await durable.promise; } });
    const frame = await fixture.source.capture();
    const pending = fixture.source.click(frame, { ...clickEvidence, deadlineAtMs });
    const { intentId } = await writing.promise;
    await interrupt(fixture);
    durable.resolve();
    assert.deepEqual(await pending, { performed: false, reason, intentId, inputStatus: 'refused' });
    assert.deepEqual(fixture.sent, []);
  });
});

test('native refusals are distinct from unconfirmed attempts and no-log actions keep their prior shape', async t => {
  const intents = [];
  const { source, sent } = setup(t, { recordActionIntent: intent => intents.push(intent),
    errors: ['click-frame-pixels-changed', 'worker disconnected'] });
  const changed = await source.click(await source.capture(), clickEvidence);
  assert.deepEqual(changed, { performed: false, reason: 'click-frame-pixels-changed',
    intentId: intents[0].intentId, inputStatus: 'refused' });
  const disconnected = await source.click(await source.capture(), clickEvidence);
  assert.deepEqual(disconnected, { performed: false, reason: 'worker disconnected',
    intentId: intents[1].intentId, inputStatus: 'unconfirmed' });
  assert.notEqual(intents[1].intentId, intents[0].intentId);
  assert.deepEqual(await source.click(await source.capture(), clickEvidence), { performed: false, reason: 'already-clicked' });
  assert.equal(sent.length, 2);
  assert.equal(intents.length, 2);

  const plain = setup(t).source;
  assert.deepEqual(await plain.click(await plain.capture(), clickEvidence), { performed: true, runId: 'run',
    matchId: 'match', roundId: 'round', turnId: 'turn', tile: '6m', frameIndex: 0, geometryVersion: 'geometry-1',
    screenPoint: { x: -77, y: 106 }, tickMs: 9050 });
});

test('window clicks retain their selected route and never fall back after native refusal or uncertain delivery', async t => {
  const intents = [];
  const { source, sent } = setup(t, { recordActionIntent: intent => intents.push(intent),
    errors: ['window-click-target-unavailable', undefined, 'window-click-unconfirmed'] });
  const frame = await source.capture();
  assert.deepEqual(await source.click(frame, { ...clickEvidence, clickMode: 'automatic' }),
    { performed: false, reason: 'invalid-click-mode' });
  assert.deepEqual(sent, []);
  assert.deepEqual(intents, []);

  const windowClick = { ...clickEvidence, clickMode: 'window' };
  const refused = await source.click(frame, windowClick);
  assert.equal(refused.reason, 'window-click-target-unavailable');
  assert.equal(refused.inputStatus, 'refused');
  assert.equal(refused.intentId, intents[0].intentId);
  assert.deepEqual(await source.click(frame, windowClick), { performed: false, reason: 'new-frame-required' });
  assert.equal(sent.length, 1);

  const delivered = await source.click(await source.capture(), windowClick);
  assert.equal(delivered.performed, true);
  assert.equal(delivered.clickMode, 'window');
  assert.equal(delivered.inputStatus, 'sent');
  assert.equal(delivered.intentId, intents[1].intentId);
  assert.deepEqual(sent[1], { op: 'click', clickMode: 'window', handle: 44, region, processId: 11, version: 'geometry-1',
    x: 3, y: 6, digest, until: 9300 });

  const nextTurn = { ...windowClick, turnId: 'next-turn' };
  const unconfirmed = await source.click(await source.capture(), nextTurn);
  assert.equal(unconfirmed.reason, 'window-click-unconfirmed');
  assert.equal(unconfirmed.inputStatus, 'unconfirmed');
  assert.equal(unconfirmed.intentId, intents[2].intentId);
  assert.deepEqual(await source.click(await source.capture(), { ...nextTurn, clickMode: 'pointer' }),
    { performed: false, reason: 'already-clicked' });
  assert.deepEqual(sent.map(command => command.clickMode), ['window', 'window', 'window']);
  assert.deepEqual(intents.map(intent => intent.clickMode), ['window', 'window', 'window']);
});

const controlEvidence = { runId: 'run', matchId: 'match', roundId: 'round', turnId: 'turn',
  stepId: 'claim', control: 'peng', bounds: [2, 4, 3, 5], deadlineAtMs: 2500 };

test('practice controls require an opted-in, armed source and the exact fresh foreground frame', async t => {
  const ordinary = setup(t);
  assert.deepEqual(await ordinary.source.clickControl(await ordinary.source.capture(), controlEvidence),
    { performed: false, reason: 'practice-controls-disabled' });
  assert.deepEqual(ordinary.sent, []);

  const background = setup(t, { practiceControls: true, foreground: false });
  assert.deepEqual(await background.source.clickControl(await background.source.capture(), controlEvidence),
    { performed: false, reason: 'frame-not-current' });
  assert.deepEqual(background.sent, []);

  const { source, sent, advance } = setup(t, { practiceControls: true });
  const frame = await source.capture();
  source.setAutoEnabled(false);
  assert.deepEqual(await source.clickControl(frame, controlEvidence), { performed: false, reason: 'automation-off' });
  source.setAutoEnabled(true);
  assert.deepEqual(await source.clickControl({ ...frame }, controlEvidence),
    { performed: false, reason: 'frame-not-current' });
  for (const malformed of [{ control: 'settings' }, { stepId: '' }, { bounds: [1, 2, 3] }])
    assert.deepEqual(await source.clickControl(frame, { ...controlEvidence, ...malformed }),
      { performed: false, reason: 'missing-control-evidence' });
  assert.deepEqual(await source.clickControl(frame, { ...controlEvidence, bounds: [8, 9, 3, 5] }),
    { performed: false, reason: 'invalid-control-bounds' });
  assert.deepEqual(await source.clickControl(frame, { ...controlEvidence, clickMode: 'pointer' }),
    { performed: false, reason: 'invalid-click-mode' });
  advance(300);
  assert.deepEqual(await source.clickControl(frame, controlEvidence), { performed: false, reason: 'click-deadline-passed' });
  assert.deepEqual(sent, []);
});

test('a practice step records screenshot evidence and both click routes share its single-shot identity', async t => {
  const intents = [];
  const { source, sent } = setup(t, { practiceControls: true, recordActionIntent: intent => intents.push(intent) });
  const frame = await source.capture();
  const clicked = await source.clickControl(frame, controlEvidence);
  assert.deepEqual(clicked, {
    performed: true, runId: 'run', matchId: 'match', roundId: 'round', turnId: 'turn', stepId: 'claim', control: 'peng',
    clickMode: 'window', geometryVersion: 'geometry-1', frameIndex: frame.frameIndex, screenPoint: { x: -77, y: 106 },
    tickMs: 9050, intentId: intents[0].intentId, inputStatus: 'sent',
  });
  assert.deepEqual(intents[0], {
    intentId: clicked.intentId, runId: 'run', matchId: 'match', roundId: 'round', turnId: 'turn', stepId: 'claim',
    control: 'peng', clickMode: 'window', frameIndex: frame.frameIndex,
    window: { handle: 44, processId: 11, region, geometryVersion: 'geometry-1' },
    bounds: [2, 4, 3, 5], clientPoint: { x: 3, y: 6 }, screenPoint: { x: -77, y: 106 },
    rgbSha256Base64: digest, untilTickMs: 9300,
  });
  assert.deepEqual(await source.click(frame, { ...clickEvidence, stepId: 'discard' }),
    { performed: false, reason: 'new-frame-required' });
  const nextFrame = await source.capture();
  assert.deepEqual(await source.click(nextFrame, { ...clickEvidence, stepId: 'claim' }),
    { performed: false, reason: 'already-clicked' });
  assert.equal((await source.click(nextFrame, { ...clickEvidence, stepId: 'discard' })).inputStatus, 'sent');
  assert.equal(intents[1].stepId, 'discard');
  assert.equal(intents[1].tile, '6m');
  assert.deepEqual(sent.map(command => command.clickMode), ['window', 'window']);
  assert.deepEqual(sent[0], { op: 'click', clickMode: 'window', handle: 44, region, processId: 11,
    version: 'geometry-1', x: 3, y: 6, digest, until: 9300 });
});

test('practice controls require a new capture to retry a refusal and never retry uncertain input', async t => {
  const { source, sent } = setup(t, { practiceControls: true, errors: ['click-frame-pixels-changed', 'window-click-unconfirmed'] });
  const frame = await source.capture();
  assert.deepEqual(await source.clickControl(frame, controlEvidence),
    { performed: false, reason: 'click-frame-pixels-changed', inputStatus: 'refused' });
  assert.deepEqual(await source.clickControl(frame, controlEvidence), { performed: false, reason: 'new-frame-required' });
  assert.deepEqual(await source.clickControl(await source.capture(), controlEvidence),
    { performed: false, reason: 'window-click-unconfirmed', inputStatus: 'unconfirmed' });
  assert.deepEqual(await source.clickControl(await source.capture(), controlEvidence),
    { performed: false, reason: 'already-clicked' });
  assert.equal(sent.length, 2);
});

test('disarming a pending practice control stops the native click before input', async t => {
  const writing = deferred();
  const durable = deferred();
  const { source, sent } = setup(t, { practiceControls: true, recordActionIntent: async intent => {
    writing.resolve(intent);
    await durable.promise;
  } });
  const frame = await source.capture();
  const clicking = source.clickControl(frame, controlEvidence);
  const intent = await writing.promise;
  source.setAutoEnabled(false);
  durable.resolve();
  assert.deepEqual(await clicking,
    { performed: false, reason: 'cancelled', intentId: intent.intentId, inputStatus: 'refused' });
  assert.deepEqual(sent, []);
});

const orderedGuardRegions = [[0, 0, 10, 2], [2, 5, 3, 3]];
const discardGuardKind = 'practice-discard-rectangles';
const controlGuardKind = 'practice-control-rectangles';
const pattern = Buffer.from(rgb.map((_, index) => index % 251));
const expectedGuardDigest = createHash('sha256').update(pattern.subarray(0, 60))
  .update(pattern.subarray(156, 165)).update(pattern.subarray(186, 195)).update(pattern.subarray(216, 225)).digest('base64');

test('practice-only discard guards hash ordered immutable RGB ranges and keep the full image digest', async t => {
  let saved;
  const { source, sent } = setup(t, { practiceControls: true, pixels: pattern,
    recordActionIntent(intent) {
      saved = structuredClone(intent);
      intent.pixelGuard.regions[0][0] = 20;
    },
    finishClick: command => ({ x: -77, y: 106, tickMs: 9050,
      pixelGuardRgbSha256Base64: command.pixelGuard.rgbSha256Base64 }) });
  const frame = await source.capture();
  frame.data.fill(0);
  const result = await source.click(frame, { ...clickEvidence, stepId: 'discard', guardRegions: orderedGuardRegions });
  assert.equal(result.inputStatus, 'sent');
  assert.equal(result.pixelGuardRgbSha256Base64, expectedGuardDigest);
  assert.equal(saved.rgbSha256Base64, createHash('sha256').update(pattern).digest('base64'));
  assert.equal(saved.rgbSha256Base64, sent[0].digest);
  assert.deepEqual(saved.pixelGuard, { kind: discardGuardKind, regions: orderedGuardRegions,
    rgbSha256Base64: expectedGuardDigest });
  assert.deepEqual(saved.pixelGuard, sent[0].pixelGuard);
  assert.equal(sent[0].practiceControl, undefined);
});

test('guarded practice controls retain the full hash and require a matching worker receipt', async t => {
  const intents = [];
  const { source, sent } = setup(t, { practiceControls: true, pixels: pattern,
    recordActionIntent: intent => intents.push(intent),
    finishClick: command => ({ x: -77, y: 106, tickMs: 9050,
      pixelGuardRgbSha256Base64: command.practiceControl === 'peng' ? command.pixelGuard.rgbSha256Base64 : 'wrong' }) });
  const action = { ...controlEvidence, guardRegions: orderedGuardRegions };
  const clicked = await source.clickControl(await source.capture(), action);
  assert.equal(clicked.inputStatus, 'sent');
  assert.equal(clicked.pixelGuardRgbSha256Base64, expectedGuardDigest);
  assert.equal(clicked.intentId, intents[0].intentId);
  assert.equal(intents[0].control, 'peng');
  assert.equal(intents[0].rgbSha256Base64, createHash('sha256').update(pattern).digest('base64'));
  assert.equal(intents[0].rgbSha256Base64, sent[0].digest);
  assert.deepEqual(intents[0].pixelGuard, { kind: controlGuardKind, regions: orderedGuardRegions,
    rgbSha256Base64: expectedGuardDigest });
  assert.deepEqual(intents[0].pixelGuard, sent[0].pixelGuard);
  assert.equal(sent[0].practiceControl, 'peng');
  assert.equal(sent[0].clickMode, 'window');

  const nextAction = { ...action, control: 'hu', stepId: 'next' };
  const unconfirmed = await source.clickControl(await source.capture(), nextAction);
  assert.equal(unconfirmed.reason, 'window-click-unconfirmed');
  assert.equal(unconfirmed.inputStatus, 'unconfirmed');
  assert.equal((await source.clickControl(await source.capture(), nextAction)).reason, 'already-clicked');
  assert.equal(sent.length, 2);
});

test('guarded input can finish a slower recheck without extending the turn or unguarded limits', async t => {
  const { source, sent, advance } = setup(t, { practiceControls: true, recordActionIntent() {},
    finishClick: command => ({ x: -77, y: 106, tickMs: 9310,
      pixelGuardRgbSha256Base64: command.pixelGuard.rgbSha256Base64 }) });
  const frame = await source.capture();
  advance(310);
  assert.equal((await source.clickControl(frame, controlEvidence)).reason, 'click-deadline-passed');
  const action = { ...controlEvidence, guardRegions: orderedGuardRegions, deadlineAtMs: 2440 };
  assert.equal((await source.clickControl(frame, action)).inputStatus, 'sent');
  assert.equal(sent[0].until, 9440);

  const delayed = await source.capture();
  advance(500);
  assert.equal((await source.clickControl(delayed, { ...action, stepId: 'delayed', deadlineAtMs: 4000 })).reason,
    'click-deadline-passed');
  assert.equal(sent.length, 1);
});

test('guard rectangles require practice step scope, window delivery and coverage of the target point', async t => {
  const legacy = setup(t);
  const ordinary = await legacy.source.capture();
  assert.deepEqual(await legacy.source.click(ordinary, { ...clickEvidence, stepId: 'fake', guardRegions: orderedGuardRegions }),
    { performed: false, reason: 'invalid-click-pixel-guard' });
  assert.deepEqual(await legacy.source.clickControl(ordinary, { ...controlEvidence, guardRegions: orderedGuardRegions }),
    { performed: false, reason: 'practice-controls-disabled' });
  assert.deepEqual(legacy.sent, []);
  const practice = setup(t, { practiceControls: true });
  const frame = await practice.source.capture();
  assert.equal((await practice.source.click(frame, { ...clickEvidence, guardRegions: orderedGuardRegions })).reason,
    'invalid-click-pixel-guard');
  assert.equal((await practice.source.clickControl(frame, { ...controlEvidence, guardRegions: orderedGuardRegions,
    clickMode: 'pointer' })).reason, 'invalid-click-mode');
  for (const guardRegions of [[], [[0, 0, 10, 1]], [[-1, 0, 10, 12]], [[0, 0, 11, 12]],
    [[0, 0, 10, 12], [2, 4, 1, 1]], Array.from({ length: 33 }, () => [3, 6, 1, 1])]) {
    assert.equal((await practice.source.click(frame, { ...clickEvidence, stepId: 'discard', guardRegions })).reason,
      'invalid-click-pixel-guard');
    assert.equal((await practice.source.clickControl(frame, { ...controlEvidence, guardRegions })).reason,
      'invalid-click-pixel-guard');
  }
  assert.deepEqual(practice.sent, []);
});

test('a guarded discard with a missing final worker receipt is unconfirmed, not eligible for a retry', async t => {
  const { source, sent } = setup(t, { practiceControls: true, errors: ['click-frame-pixels-changed'] });
  const action = { ...clickEvidence, stepId: 'discard', guardRegions: orderedGuardRegions };
  const initial = await source.capture();
  assert.equal((await source.click(initial, action)).inputStatus, 'refused');
  assert.equal((await source.click(await source.capture(), action)).inputStatus, 'unconfirmed');
  assert.equal((await source.click(await source.capture(), action)).reason, 'already-clicked');
  assert.equal(sent.length, 2);
});

test('the actual PowerShell region verifier rejects target changes and ignores unguarded decoration', {
  skip: process.platform !== 'win32',
}, () => {
  const powershell = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const program = String.raw`
    $ErrorActionPreference = 'Stop'
    $tokens = $null
    $issues = $null
    $path = Join-Path (Get-Location) 'src/phase2/windows-source-worker.ps1'
    $ast = [System.Management.Automation.Language.Parser]::ParseFile($path, [ref]$tokens, [ref]$issues)
    if ($issues) { throw ($issues | Out-String) }
    $definitions = $ast.FindAll({ param($node); $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and
        $node.Name -in 'Get-RegionDigest','Get-ClickRegionDigest' }, $true)
    foreach ($definition in $definitions) { . ([scriptblock]::Create($definition.Extent.Text)) }
    $data = ConvertFrom-Json -InputObject ([Console]::ReadLine())
    $pixels = [Convert]::FromBase64String($data.rgb)
    $atFirst = Get-ClickRegionDigest $pixels 10 12 $data.discardGuard 3 6
    $control = Get-ClickRegionDigest $pixels 10 12 $data.controlGuard 3 6 'hu'
    $pixels[64] = 250
    $outside = Get-ClickRegionDigest $pixels 10 12 $data.controlGuard 3 6 'hu'
    $pixels[189] = 100
    $target = Get-ClickRegionDigest $pixels 10 12 $data.controlGuard 3 6 'hu'
    $invalidCoverage = try { Get-ClickRegionDigest $pixels 10 12 $data.controlGuard 0 10 'hu' } catch { $_.Exception.Message }
    $unknownControl = try { Get-ClickRegionDigest $pixels 10 12 $data.controlGuard 3 6 'settings' } catch { $_.Exception.Message }
    $missingControl = try { Get-ClickRegionDigest $pixels 10 12 $data.controlGuard 3 6 } catch { $_.Exception.Message }
    $wrongKind = try { Get-ClickRegionDigest $pixels 10 12 $data.discardGuard 3 6 'hu' } catch { $_.Exception.Message }
    @{ atFirst = $atFirst; control = $control; outside = $outside; target = $target; invalidCoverage = $invalidCoverage;
        unknownControl = $unknownControl; missingControl = $missingControl; wrongKind = $wrongKind } | ConvertTo-Json -Compress
  `;
  const proc = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', program], {
    cwd: new URL('../', import.meta.url), encoding: 'utf8', windowsHide: true, timeout: 10000,
    input: JSON.stringify({ rgb: pattern.toString('base64'),
      discardGuard: { kind: discardGuardKind, regions: orderedGuardRegions, rgbSha256Base64: expectedGuardDigest },
      controlGuard: { kind: controlGuardKind, regions: orderedGuardRegions, rgbSha256Base64: expectedGuardDigest } }),
  });
  assert.equal(proc.status, 0, proc.stderr);
  const result = JSON.parse(proc.stdout);
  assert.equal(result.atFirst, expectedGuardDigest);
  assert.equal(result.control, expectedGuardDigest);
  assert.equal(result.outside, expectedGuardDigest);
  assert.notEqual(result.target, expectedGuardDigest);
  for (const field of ['invalidCoverage', 'unknownControl', 'missingControl', 'wrongKind'])
    assert.equal(result[field], 'invalid-click-pixel-guard', field);
});
