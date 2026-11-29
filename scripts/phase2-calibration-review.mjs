import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { collectCalibrationReview, draftCalibrationReview, fitCalibrationReview } from '../src/phase2/phase2-calibration-review.mjs';

const usage = `node scripts/phase2-calibration-review.mjs draft <同幀資料.json> <新審閱表.json>
node scripts/phase2-calibration-review.mjs collect <同幀資料.json> <已審閱表.json> <新標註.json>
node scripts/phase2-calibration-review.mjs fit <同幀資料.json> <已審閱表.json> <新模型.json>

同幀資料使用 schemaVersion: 1、ruleset: gamesofa-tw16、dataKind: observed 或 synthetic、decisions 陣列。
每筆 decisions 須有 split（train 或 holdout）、matchId、roundId、turnId、source（sha256 和 frameIndex）、
publicState（selfSeat、remainingTiles、openMelds），以及本人已確認合法的 candidates。openMelds 座位順序為 bottom、left、top、right。
seats 使用上述座位名稱，四家的 hand 與 melds 須完整，melds 為牌組牌碼陣列的陣列。
只修改審閱表每筆的 review 及 labels 內容。review 填寫 reviewer、evidence，未知欄另填 unknownReason。
labels.source 保留原定位。waits 為完整等待牌，legalWins 需核對胡牌限制，nextSeatCalls 為候選中下家能合法吃碰的牌。
確認沒有時填 []，無法確認填 null。建議等待牌只供核對。標註資料按來源原樣保留 observed 或 synthetic。
fit 會核對審閱依據並直接產生模型，無須另存一份標註資料。`;

const operations = { draft: draftCalibrationReview, collect: collectCalibrationReview, fit: fitCalibrationReview };

try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { help: { type: 'boolean', short: 'h' } } });
  if (values.help) console.log(usage);
  else {
    const [operation, input, ...paths] = positionals;
    if (!Object.hasOwn(operations, operation) || !input || paths.length !== (operation === 'draft' ? 1 : 2)) throw new Error(usage);
    const source = await readFile(input);
    const reviewed = operation === 'draft' ? undefined : JSON.parse(await readFile(paths[0], 'utf8'));
    const result = operations[operation](source, reviewed);
    const output = paths.at(-1);
    await writeFile(output, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
    const details = operation === 'fit' ? {
      version: result.version, splitSizes: result.splitSizes,
      targets: Object.fromEntries(Object.entries(result.targets).map(([target, report]) =>
        [target, { buckets: report.buckets.length, ...report.metrics }])),
    } : { decisions: (result.reviews ?? result.decisions).length };
    console.log(JSON.stringify({ output, operation, dataKind: result.dataKind, ...details }));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
