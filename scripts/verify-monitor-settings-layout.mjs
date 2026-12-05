import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const assets = new Map([
  ['board-display.css', '../web/phase3/board-display.css'],
  ['board-display-client.mjs', '../web/phase3/board-display-client.mjs'],
  ['board-display.mjs', '../web/phase3/board-display.mjs'],
  ['panel-layout.mjs', '../web/shared/panel-layout.mjs'],
]);
const html = `<!doctype html><html lang="zh-Hant"><meta charset="utf-8">
<link rel="stylesheet" href="/board-display.css">
<main id="board-display"></main><output id="measurements"></output>
<script type="module">
import './board-display-client.mjs';
document.querySelectorAll('.display-header button').forEach(button => {
  if (button.textContent === '設定') button.click();
});
const settings = document.querySelector('.display-monitor-settings');
const rows = [...settings.querySelectorAll('.display-settings-row')];
const gap = (left, right) => right.getBoundingClientRect().left - left.getBoundingClientRect().right;
const radius = node => {
  const style = getComputedStyle(node);
  return [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius];
};
document.querySelector('#measurements').textContent = JSON.stringify({
  open: settings.open,
  gaps: rows.map(row => {
    const controls = [...row.children].slice(1).filter(node => node.getBoundingClientRect().width > 0);
    return controls.slice(1).map((node, index) => gap(controls[index], node));
  }),
  radii: [...settings.querySelectorAll('.display-modes, .display-mode, [data-capture-select]')].map(radius),
  hiddenStatus: getComputedStyle(settings.querySelector('[role="status"]')).display,
});
</script></html>`;

const server = createServer(async (request, response) => {
  const file = assets.get(request.url.slice(1));
  if (request.url === '/') response.writeHead(200, { 'Content-Type': 'text/html' }).end(html);
  else if (file) response.writeHead(200, { 'Content-Type': file.endsWith('.css') ? 'text/css' : 'text/javascript' })
    .end(await readFile(new URL(file, import.meta.url)));
  else response.writeHead(404).end();
});
const profile = await mkdtemp(join(tmpdir(), 'om-layout-'));
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = process.env.OPEN_MAHJONG_BROWSER ?? join(process.env.ProgramFiles ?? '', 'Google', 'Chrome', 'Application', 'chrome.exe');
  for (const width of [1280, 600]) {
    const { stdout } = await promisify(execFile)(browser, ['--headless=new', '--disable-extensions',
      '--no-first-run', '--user-data-dir=' + profile, '--window-size=' + width + ',850', '--dump-dom',
      'http://127.0.0.1:' + server.address().port + '/'], { timeout: 20000, windowsHide: true });
    const output = stdout.match(/<output id="measurements">(.+?)<\/output>/u);
    assert(output, 'The browser did not render the settings fixture.');
    const { open, gaps, radii, hiddenStatus } = JSON.parse(output[1]);
    assert(open, 'The settings dialog must be visible.');
    assert.equal(gaps.length, 3, 'All three settings sections must render.');
    for (const rowGaps of gaps) {
      assert(rowGaps.length > 0, 'Each section must show at least two controls.');
      for (const distance of rowGaps) assert.equal(distance, 6, 'Adjacent controls must be 6px apart.');
    }
    assert.equal(radii.length, 7, 'Both button groups, their options and the reselect button must render.');
    for (const corners of radii) assert.deepEqual(corners, Array(4).fill('7px'));
    assert.equal(hiddenStatus, 'none', 'An empty recording status must occupy no space.');
    console.log(`Monitor settings layout passed at ${width}px.`);
  }
} finally {
  server.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
