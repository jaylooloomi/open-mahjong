import { isCliEntry } from './src/shared/cli-entry.mjs';
import { runCli } from './scripts/verify-settlement-line-items.mjs';
export * from './scripts/verify-settlement-line-items.mjs';

if (isCliEntry(import.meta.url)) await runCli();
