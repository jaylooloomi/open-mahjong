import { isCliEntry } from './src/shared/cli-entry.mjs';
import { runCli } from './scripts/verify-right-second-meld.mjs';
export * from './scripts/verify-right-second-meld.mjs';

if (isCliEntry(import.meta.url)) await runCli();
