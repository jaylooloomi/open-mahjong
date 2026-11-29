import { isCliEntry } from './src/shared/cli-entry.mjs';
import { runCli } from './scripts/verify-left-flowers.mjs';
export * from './scripts/verify-left-flowers.mjs';

if (isCliEntry(import.meta.url)) await runCli();
