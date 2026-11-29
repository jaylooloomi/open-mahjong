import { isCliEntry } from './src/shared/cli-entry.mjs';
import { runCli } from './scripts/verify-top-flowers.mjs';
export * from './scripts/verify-top-flowers.mjs';

if (isCliEntry(import.meta.url)) await runCli();
