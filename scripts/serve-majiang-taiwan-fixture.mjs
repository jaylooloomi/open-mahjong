import { readFile, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTableJournal, readLocalJson } from './local-table-journal.mjs';
import { prepareMajiangTaiwan } from './prepare-majiang-taiwan.mjs';
import { createStrategyRuntime } from '../src/phase2/phase2-strategy.mjs';

const args = process.argv.slice(2);
const optical = args[0] === '--optical';
const [checkout, requestedPort = optical ? '8768' : '8766'] = optical ? args.slice(1) : args;
const host = '127.0.0.1';
const port = Number(requestedPort);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('Usage: node scripts/serve-majiang-taiwan-fixture.mjs [--optical] [game-checkout] [port]');
}
const gameRoot = checkout ? await realpath(checkout) : await prepareMajiangTaiwan();
const fixturePrefix = '/_open-mahjong';
const cssPath = `${fixturePrefix}/visual.css`;
const css = new URL('../simulator/majiang-taiwan/integration/majiang-taiwan-visual.css', import.meta.url);
const accessibleClient = new URL('../simulator/majiang-taiwan/integration/majiang-taiwan-accessibility.mjs', import.meta.url);
const journalDirectory = optical ? '../output/phase3-table-logs/' : '../output/local-table-logs/';
const journal = createTableJournal(fileURLToPath(new URL(journalDirectory, import.meta.url)));
function opticalSessionSeed(referer, origin) {
  if (typeof referer !== 'string') return null;
  const page = URL.parse(referer);
  if (page?.origin !== origin || !['/', '/index.html'].includes(page.pathname)) return null;
  const seeds = [...page.searchParams].filter(([name]) => name.toLowerCase() === 'seed');
  if (seeds.length !== 1 || !/^[1-9][0-9]*$/u.test(seeds[0][1])) return null;
  const seed = Number(seeds[0][1]);
  return Number.isSafeInteger(seed) && seed < 2147483647 ? seed : null;
}
const marks = ['origin', 'corner', 'eligibility', 'active', 'result'].map(name =>
  `<span class="open-fixture-mark open-fixture-${name}" aria-hidden="true"></span>`).join('\n');
async function renderBoard() {
  const source = await readFile(resolve(gameRoot, 'index.html'), 'utf8');
  if (!source.includes('</head>') || !source.includes('</main>')) {
    throw new Error('The game checkout does not expose the expected board markup.');
  }
  if (optical) return source.replace('</head>',
    `<meta name="local-game-journal" content="${fixturePrefix}/journal">\n</head>`)
    .replace('</title>', '｜Open Mahjong Phase Three</title>');
  return source.replace('</head>', `<meta name="local-game-journal" content="${fixturePrefix}/journal">
  <script type="module" src="${fixturePrefix}/accessibility.mjs"></script>
  <link rel="stylesheet" href="${cssPath}">\n</head>`)
  .replace('</main>', `${marks}\n  </main>`)
  .replace('</title>', '｜Open Mahjong 測試牌桌</title>');
}

const mimeTypes = {
  css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json',
  svg: 'image/svg+xml', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', woff: 'font/woff', woff2: 'font/woff2',
};
const inputCheckPage = `<!doctype html>
<html lang="zh-Hant">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Open Mahjong 滑鼠輸入測試</title>
<style>
  body { font: 18px system-ui, sans-serif; margin: 2rem; }
  button { display: block; padding: 1rem 2rem; margin-bottom: 1rem; font: inherit; color: white; background: #5b288d; }
</style>
<h1>滑鼠輸入測試</h1>
<button id="target">測試點擊</button>
<output id="result" aria-live="polite">等待點擊</output>
<script>
  let count = 0;
  document.querySelector('#target').addEventListener('click', event => {
    document.querySelector('#result').textContent =
      '第 ' + ++count + ' 次點擊 · ' + (event.isTrusted ? '可信輸入' : '程式觸發') +
      ' · (' + event.clientX + ', ' + event.clientY + ')';
  });
</script>
</html>`;

const server = createServer(async (request, response) => {
  const send = (status, type, content) => {
    response.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    response.end(request.method === 'HEAD' ? undefined : content);
  };
  if (request.method === 'POST') {
    const origin = `http://${host}:${port}`;
    if (request.headers.origin !== origin || request.headers.host !== `${host}:${port}` ||
        !request.headers['content-type']?.startsWith('application/json')) return send(403, 'text/plain', 'Local table only.');
    try {
      if (request.url === `${fixturePrefix}/journal`) {
        const batch = await readLocalJson(request);
        if (optical && batch?.[0]?.seq === 1 && batch[0].type === 'session.start') {
          batch[0].details = { ...batch[0].details, requestedSeed: opticalSessionSeed(request.headers.referer, origin) };
        }
        await journal(batch);
        return send(200, 'application/json', '{}');
      }
      if (!optical && request.url === `${fixturePrefix}/recommend`) {
        const table = await readLocalJson(request);
        if (table?.state?.seats?.length !== 4 || table.state.seats[0].hand?.length > 17 ||
            !Array.isArray(table.turn?.candidateSlots) || table.turn.candidateSlots.length > 17) {
          return send(400, 'text/plain', 'Invalid local hand.');
        }
        const decision = createStrategyRuntime().recommend(table, table.availableAtMs);
        return send(200, 'application/json', JSON.stringify({ id: decision?.recommendedSlotId ?? null }));
      }
      return send(404, 'text/plain', 'Not found');
    } catch (error) { return send(400, 'text/plain', error.message); }
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') return send(405, 'text/plain', 'Method not allowed');
  try {
    const pathname = decodeURIComponent(new URL(request.url, `http://${host}:${port}`).pathname);
    if (pathname === '/' || pathname === '/index.html') return send(200, 'text/html; charset=utf-8', await renderBoard());
    if (!optical && pathname === cssPath) return send(200, 'text/css; charset=utf-8', await readFile(css));
    if (!optical && pathname === `${fixturePrefix}/accessibility.mjs`) return send(200, 'text/javascript; charset=utf-8', await readFile(accessibleClient));
    if (pathname === `${fixturePrefix}/input-check`) return send(200, 'text/html; charset=utf-8', inputCheckPage);
    if (!/^\/(src|img|audio)\//.test(pathname) || pathname.includes('\\')) return send(404, 'text/plain', 'Not found');
    const extension = pathname.split('.').at(-1).toLowerCase();
    if (!Object.hasOwn(mimeTypes, extension)) return send(404, 'text/plain', 'Not found');
    const path = await realpath(resolve(gameRoot, `.${pathname}`));
    const mountedPath = relative(gameRoot, path);
    if (isAbsolute(mountedPath) || mountedPath === '..' || mountedPath.startsWith(`..${sep}`)) {
      return send(404, 'text/plain', 'Not found');
    }
    send(200, mimeTypes[extension], await readFile(path));
  } catch {
    send(404, 'text/plain', 'Not found');
  }
});

server.listen(port, host, () => {
  console.log(`Open Mahjong ${optical ? 'optical practice table' : 'browser fixture'} http://${host}:${port}/`);
  console.log(`Trusted mouse input check http://${host}:${port}${fixturePrefix}/input-check`);
});
