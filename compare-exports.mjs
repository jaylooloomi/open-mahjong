import { isCliEntry } from './src/shared/cli-entry.mjs';
import { runCli } from './scripts/compare-exports.mjs';
export * from './scripts/compare-exports.mjs';

if (isCliEntry(import.meta.url)) await runCli();
