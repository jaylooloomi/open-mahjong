import { isCliEntry } from './src/shared/cli-entry.mjs';
import { runCli } from './scripts/verify-left-second-meld.mjs';
export * from './scripts/verify-left-second-meld.mjs';

if (isCliEntry(import.meta.url)) await runCli();
