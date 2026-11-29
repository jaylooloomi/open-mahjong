import { isCliEntry } from './src/shared/cli-entry.mjs';
import { runCli } from './scripts/verify-top-melds.mjs';
export * from './scripts/verify-top-melds.mjs';

if (isCliEntry(import.meta.url)) await runCli();
