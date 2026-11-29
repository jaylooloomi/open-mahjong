import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { link, mkdtemp, readFile, readdir, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildSnapshotDocument, emptyState } from '../src/phase1/snapshot.mjs';

test('analysis and correction refuse aliased destinations while preserving source files', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'open-mahjong-cli-'));
  const file = name => join(directory, name);
  t.after(async () => {
    for (const name of await readdir(directory)) await rm(file(name));
    await rmdir(directory);
  });
  const original = JSON.stringify(buildSnapshotDocument({
    source: { kind: 'image', name: 'fixture.png', sha256: '0'.repeat(64) },
    snapshots: [{ sequence: 0, source: { timeMs: 0, frameIndex: null }, state: emptyState(), roundId: null }],
  }));
  const document = file('source.json');
  const alias = file('alias.json');
  const correction = file('correction.json');
  const output = file('corrected.json');
  await writeFile(document, original);
  await link(document, alias);
  const request = JSON.stringify({ sequence: 0, path: '/seats/0/hand', value: ['E'], reason: 'Check source preservation.' });
  await writeFile(correction, request);
  const run = args => spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/cli.mjs', import.meta.url)), ...args],
    { encoding: 'utf8', windowsHide: true });
  for (const target of [document, alias, correction]) {
    const result = run(['correct', document, '--correction', correction, '--output', target]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Output paths must differ/);
  }
  for (const result of [
    run(['image', document, '--output', alias]),
    run(['image', document, '--output', output, '--report', output]),
    run(['resegment', document, '--output', alias]),
  ]) {
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Output paths must differ/);
  }
  const corrected = run(['correct', document, '--correction', correction, '--output', output]);
  assert.equal(corrected.status, 0, corrected.stderr);
  assert.deepEqual(JSON.parse(await readFile(output, 'utf8')).snapshots[0].state.seats[0].hand, ['E']);
  assert.equal(await readFile(document, 'utf8'), original);
  assert.equal(await readFile(correction, 'utf8'), request);
});
