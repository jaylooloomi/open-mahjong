import { isCliEntry } from './src/shared/cli-entry.mjs';
import { runCli } from './scripts/verify-right-flowers.mjs';
export * from './scripts/verify-right-flowers.mjs';

if (isCliEntry(import.meta.url)) await runCli();
