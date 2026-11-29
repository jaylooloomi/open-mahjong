import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { fitRiskCalibration } from '../src/phase2/phase2-calibration-fit.mjs';

const usage = 'node scripts/phase2-calibrate.mjs <dataset.json> <new-model.json>';
try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { help: { type: 'boolean' } } });
  if (values.help) console.log(usage);
  else {
    if (positionals.length !== 2) throw new Error(usage);
    const [input, output] = positionals;
    const bytes = await readFile(input);
    const dataset = JSON.parse(bytes.toString('utf8'));
    const model = fitRiskCalibration(dataset, createHash('sha256').update(bytes).digest('hex'));
    await writeFile(output, JSON.stringify(model, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify({
      output, version: model.version, dataKind: model.dataKind,
      targets: Object.fromEntries(Object.entries(model.targets).map(([target, report]) =>
        [target, { buckets: report.buckets.length, ...report.metrics }])),
    }));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
