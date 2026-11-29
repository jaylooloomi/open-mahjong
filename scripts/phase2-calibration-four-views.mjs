import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { prepareFourViewCalibrationInput } from '../src/phase2/phase2-calibration-four-views.mjs';

const usage = `node scripts/phase2-calibration-four-views.mjs <四視角同步清單.json> <新的同幀資料.json>

使用 schemaVersion: 1、ruleset: gamesofa-tw16、dataKind: observed 或 synthetic。
matches 每筆填 matchId、split（train 或 holdout）及 views。
views 以 bottom、left、top、right 定位各視角的本人，並附 video、snapshotFile、snapshotSha256。
決策填 matchId、roundId、turnId、selfSeat、獨立審閱過的 candidates 和 candidateReview（reviewer、evidence）。
每筆附 syncReview（reviewer、eventId、evidence）及四個 anchors（frameIndex、timeMs、各自 roundId、syncEvidence）。
只以精確指定的畫格及各視角本人的完整手牌彙整。輪次、餘牌及各視角可互相比對的牌河與牌組證據須相容。
相對影片和快照路徑以同步清單所在目錄為準。輸出可交給 phase2-calibration-review.mjs draft。`;

async function fileDigest(file) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest('hex');
}

try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { help: { type: 'boolean', short: 'h' } } });
  if (values.help) console.log(usage);
  else {
    if (positionals.length !== 2) throw new Error(usage);
    const [manifest, output] = positionals;
    const base = dirname(resolve(manifest));
    const bundle = await prepareFourViewCalibrationInput(await readFile(manifest), async ({ video, snapshotFile }) => {
      const videoSha256 = await fileDigest(resolve(base, video));
      return { videoSha256, snapshotBytes: await readFile(resolve(base, snapshotFile)) };
    });
    await writeFile(output, JSON.stringify(bundle, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify({ output, dataKind: bundle.dataKind, decisions: bundle.decisions.length }));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
