import { isCliEntry } from './src/shared/cli-entry.mjs';
import { runCli } from './scripts/catalog-study.mjs';
export * from './scripts/catalog-study.mjs';

if (isCliEntry(import.meta.url)) await runCli();
