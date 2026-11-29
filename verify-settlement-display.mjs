import { isCliEntry } from './src/shared/cli-entry.mjs';
import { runCli } from './scripts/verify-settlement-display.mjs';
export * from './scripts/verify-settlement-display.mjs';

if (isCliEntry(import.meta.url)) await runCli();
