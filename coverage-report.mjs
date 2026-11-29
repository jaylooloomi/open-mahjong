import { isCliEntry } from './src/shared/cli-entry.mjs';
import { runCli } from './scripts/coverage-report.mjs';
export * from './scripts/coverage-report.mjs';

if (isCliEntry(import.meta.url)) await runCli();
