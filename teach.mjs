import { isCliEntry } from './src/shared/cli-entry.mjs';
import { runCli } from './scripts/teach.mjs';
export * from './scripts/teach.mjs';

if (isCliEntry(import.meta.url)) await runCli();
