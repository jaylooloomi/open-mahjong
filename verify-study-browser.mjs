import { isCliEntry } from './src/shared/cli-entry.mjs';
import { runCli } from './scripts/verify-study-browser.mjs';
export * from './scripts/verify-study-browser.mjs';

if (isCliEntry(import.meta.url)) await runCli();
