import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import test from 'node:test';
import { createWindowsWindowSource } from '../src/phase2/windows-source.mjs';

const region = { x: 10, y: 5, width: 40, height: 32 };
const pixels = Buffer.from(Array.from({ length: region.width * region.height * 3 }, (_, index) => index % 251));
const tile = { x: 4, y: 20, width: 8, height: 8, label: '未知', recommended: true };
const seat = { x: 21, y: 3, width: 16, height: 16, label: '右家', role: 'seat', anchor: 'right' };
const guardRegions = [[0, 11, 40, 15]];
const deadline = { deadlineAtMs: 3800, guardRegions };
const sha = data => createHash('sha256').update(data).digest('base64');
const guardDigest = sha(pixels.subarray(11 * 40 * 3, 26 * 40 * 3));
const presentedMark = (mark, index) => {
  const offset = mark.role === 'seat' ? 2 : 3;
  return { index, x: mark.x + offset, y: mark.y + offset, role: mark.role, anchor: mark.anchor,
    labelX: mark.x, labelY: Math.max(mark.y - 10, 0), labelWidth: mark.width, labelHeight: 14 };
};
const present = command => ({ visible: true, markers: command.marks.length,
  presentedTickMs: 5075, pixelGuardRgbSha256Base64: command.pixelGuard?.rgbSha256Base64,
  presentation: command.marks.map(presentedMark) });

function fixture({ practiceControls = true, overlayVisible, reply = present } = {}) {
  const sent = [];
  let clock = 3050;
  const source = createWindowsWindowSource({ handle: -16, region, practiceControls, now: () => clock, worker: {
    close() {},
    async request(command) {
      sent.push(command);
      if (command.op === 'capture') return { tickMs: 5000, rgb: pixels.toString('base64'), overlayVisible,
        geometry: { version: 'current', processId: 27, width: 40, height: 32, foreground: true } };
      if (command.op === 'overlay-show') return reply(command);
      if (command.op === 'overlay-clear') return { visible: false };
      throw new Error(`unexpected operation: ${command.op}`);
    },
  } });
  return { source, sent, expire() { clock = 3950; } };
}

test('practice overlay binds guard and presentation to the immutable current frame', async () => {
  const { source, sent } = fixture({ overlayVisible: true });
  const frame = await source.capture();
  frame.data.fill(0);
  const result = await source.showOverlay(frame, [tile, seat], deadline);
  assert.equal(result.visible, true);
  assert.equal(result.frameIndex, 0);
  assert.equal(result.presentedTickMs, 5075);
  assert.equal(result.confirmedAtMs, 3050);
  assert.equal(result.pixelGuardRgbSha256Base64, guardDigest);
  assert.equal(frame.overlayVisible, true);
  assert.deepEqual(sent[1], { op: 'overlay-show', handle: -16, region, processId: 27, version: 'current',
    digest: sha(pixels), until: 5750, practiceOverlay: true, captureMode: 'screen',
    marks: [{ ...tile, role: 'tile' }, { ...seat, recommended: false }],
    pixelGuard: { kind: 'practice-overlay-rectangles', regions: guardRegions, rgbSha256Base64: guardDigest } });
  assert.deepEqual(result.presentation, sent[1].marks.map(presentedMark));
  source.close();
});

test('a seat label can show its badge, stats and all three suits', async () => {
  const { source } = fixture();
  const frame = await source.capture();
  const label = '上家\t疑似听牌\n剩 4 路 · 每路 25%\n萬 1\n筒 2\n條 3 / 4';
  const result = await source.showOverlay(frame, [{ ...seat, label }], deadline);
  assert.equal(result.visible, true);
  source.close();
});

test('legacy overlay retains a whole-frame request and cannot use a practice guard', async () => {
  const { source, sent } = fixture({ practiceControls: false, overlayVisible: true });
  const frame = await source.capture();
  assert.equal(frame.overlayVisible, undefined);
  assert.equal((await source.showOverlay(frame, [tile], deadline)).reason, 'practice-controls-disabled');
  assert.equal((await source.showOverlay(frame, [tile], deadline.deadlineAtMs)).visible, true);
  assert.deepEqual(sent[1], { op: 'overlay-show', handle: -16, region, processId: 27, version: 'current',
    digest: sha(pixels), until: 5750, marks: [tile] });
  source.close();
});

test('guard coverage is required for each marked tile and invalid practice marks clear a prior presentation', async () => {
  const { source, sent } = fixture();
  const frame = await source.capture();
  assert.equal((await source.showOverlay(frame, [tile, seat], deadline)).visible, true);
  assert.equal((await source.showOverlay(frame, [tile, seat, { ...tile, y: 3, recommended: false }], deadline)).reason,
    'invalid-overlay-pixel-guard');
  assert.equal((await source.showOverlay(frame, [seat, { ...seat, x: 0 }], deadline)).reason, 'invalid-overlay-labels');
  assert.equal((await source.showOverlay(frame, [{ ...seat, anchor: 'outside' }], deadline)).reason, 'invalid-overlay-labels');
  assert.deepEqual(sent.map(command => command.op), ['capture', 'overlay-show', 'overlay-clear']);
  source.close();
});

test('native practice overlay refuses an incorrect compositor receipt and clears the layer', async () => {
  const { source, sent } = fixture({ reply: command => {
    const result = present(command);
    result.presentation[0].x++;
    return result;
  } });
  const frame = await source.capture();
  const result = await source.showOverlay(frame, [tile], deadline);
  assert.deepEqual(result, { visible: false, reason: 'overlay-presentation-unconfirmed', markers: 0 });
  assert.deepEqual(sent.map(command => command.op), ['capture', 'overlay-show', 'overlay-clear']);
  source.close();
});

test('turn expiry and an explicit hide cannot publish an in-flight practice result', async () => {
  const sent = Promise.withResolvers();
  const finished = Promise.withResolvers();
  const { source, sent: ops, expire } = fixture({ reply: command => {
    sent.resolve(command);
    return finished.promise;
  } });
  const frame = await source.capture();
  const showing = source.showOverlay(frame, [tile], deadline);
  const command = await sent.promise;
  const hiding = source.hideOverlay();
  finished.resolve(present(command));
  assert.equal((await showing).reason, 'overlay-cancelled');
  await hiding;
  expire();
  assert.equal((await source.showOverlay(frame, [tile], deadline)).reason, 'overlay-expired');
  assert.deepEqual(ops.map(op => op.op), ['capture', 'overlay-show', 'overlay-clear']);
  source.close();
});

test('a compositor receipt returned after the display deadline is cleared', async () => {
  const sent = Promise.withResolvers();
  const finished = Promise.withResolvers();
  const { source, sent: ops, expire } = fixture({ reply: command => {
    sent.resolve(command);
    return finished.promise;
  } });
  const showing = source.showOverlay(await source.capture(), [tile], deadline);
  const command = await sent.promise;
  expire();
  finished.resolve(present(command));
  assert.deepEqual(await showing, { visible: false, reason: 'overlay-expired', markers: 0 });
  assert.deepEqual(ops.map(op => op.op), ['capture', 'overlay-show', 'overlay-clear']);
  source.close();
});

test('the native Windows mark parser and guard accept only selected board pixels and bounded roles', {
  skip: process.platform !== 'win32',
}, () => {
  const powershell = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const program = String.raw`
    $ErrorActionPreference = 'Stop'
    [Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    $tokens = $null
    $issues = $null
    $path = Join-Path (Get-Location) 'src/phase2/windows-source-worker.ps1'
    $ast = [System.Management.Automation.Language.Parser]::ParseFile($path, [ref]$tokens, [ref]$issues)
    if ($issues) { throw ($issues | Out-String) }
    $definitions = $ast.FindAll({ param($node); $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and
        $node.Name -in 'Get-RegionDigest','Get-OverlayRegionDigest','Get-OverlayMarks' }, $true)
    foreach ($definition in $definitions) { . ([scriptblock]::Create($definition.Extent.Text)) }
    Add-Type -Path @((Join-Path (Get-Location) 'src/phase2/windows-source-native.cs'),
        (Join-Path (Get-Location) 'src/phase2/windows-overlay-native.cs')) -ReferencedAssemblies 'System.Drawing.dll','System.Windows.Forms.dll'
    $data = ConvertFrom-Json -InputObject ([Console]::ReadLine())
    $pixels = [Convert]::FromBase64String($data.rgb)
    $marks = @(Get-OverlayMarks $data.marks 40 32 $true)
    $exact = Get-OverlayRegionDigest $pixels 40 32 $data.guard $marks
    $pixels[20] = 250
    $outside = Get-OverlayRegionDigest $pixels 40 32 $data.guard $marks
    $pixels[(24 * 40 + 8) * 3] = 250
    $tileChanged = Get-OverlayRegionDigest $pixels 40 32 $data.guard $marks
    $duplicateSeat = try { Get-OverlayMarks @($data.marks[1], $data.marks[1]) 40 32 $true | Out-Null } catch { $_.Exception.Message }
    $badCoverage = try { Get-OverlayRegionDigest $pixels 40 32 $data.badGuard $marks } catch { $_.Exception.Message }
    $seatOnly = Get-OverlayRegionDigest $pixels 40 32 $data.badGuard @($marks[1])
    @{ exact = $exact; outside = $outside; tileChanged = $tileChanged; duplicateSeat = $duplicateSeat;
        badCoverage = $badCoverage; seatOnly = $seatOnly; roles = @($marks | ForEach-Object { $_.role }) } | ConvertTo-Json -Compress
  `;
  const response = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', program], {
    cwd: new URL('../', import.meta.url), encoding: 'utf8', windowsHide: true, timeout: 10000,
    input: JSON.stringify({ rgb: pixels.toString('base64'), marks: [{ ...tile, role: 'tile' }, { ...seat, recommended: false }],
      guard: { kind: 'practice-overlay-rectangles', regions: guardRegions, rgbSha256Base64: guardDigest },
      badGuard: { kind: 'practice-overlay-rectangles', regions: [[0, 0, 40, 10]], rgbSha256Base64: guardDigest } }),
  });
  assert.equal(response.status, 0, response.stderr);
  const result = JSON.parse(response.stdout);
  assert.deepEqual(result.roles, ['tile', 'seat']);
  assert.equal(result.exact, guardDigest);
  assert.equal(result.outside, guardDigest);
  assert.notEqual(result.tileChanged, guardDigest);
  assert.equal(result.duplicateSeat, 'invalid-overlay-labels');
  assert.equal(result.badCoverage, 'invalid-overlay-pixel-guard');
  assert.match(result.seatOnly, /^[A-Za-z0-9+/]{43}=$/u);
});
