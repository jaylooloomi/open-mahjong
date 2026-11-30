import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const serverScript = fileURLToPath(new URL('../scripts/serve-majiang-taiwan-fixture.mjs', import.meta.url));
const host = '127.0.0.1';

async function freePort() {
  const socket = createServer();
  const listening = once(socket, 'listening');
  socket.listen(0, host);
  await listening;
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  return port;
}

test('ordinary fixture loads pixel marks without overriding the game animation', { timeout: 10000 }, async t => {
  const checkout = await mkdtemp(join(tmpdir(), 'majiang-motion-'));
  t.after(() => rm(checkout, { recursive: true, force: true }));
  await writeFile(join(checkout, 'index.html'), '<html><head><title>Fixture</title></head><body><main class="board"></main></body></html>');
  const port = await freePort();
  const child = spawn(process.execPath, [serverScript, checkout, String(port)], { windowsHide: true });
  const exited = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  });
  const site = `http://${host}:${port}`;
  await new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', data => {
      stdout += data;
      if (stdout.includes(site)) resolve();
    });
    child.stderr.on('data', data => { stderr += data; });
    void exited.then(([code]) => reject(new Error(`Fixture server exited early (${code}): ${stderr}`)), reject);
  });

  for (const path of ['/', '/?wall_hack=open_mahjong_fast_finish']) {
    const response = await fetch(new URL(path, site));
    assert.equal(response.status, 200);
    const page = await response.text();
    assert.match(page, /open-fixture-origin/);
    assert.match(page, /open-fixture-result/);
    assert.match(page, /<link rel="stylesheet" href="\/_open-mahjong\/visual\.css">/);
    assert.doesNotMatch(page, /(?:animation|transition)\s*:\s*none/i);
  }

  const asset = await fetch(new URL('/_open-mahjong/visual.css', site));
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get('content-type'), /^text\/css/);
  const style = (await asset.text()).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(style, /\.open-fixture-origin\b/);
  assert.match(style, /game-tile\[from\]::after/);
  assert.doesNotMatch(style, /(?:^|[;{])\s*(?:-webkit-)?(?:animation|transition)(?:-[\w-]+)?\s*:/i);
});
