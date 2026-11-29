import { isCliEntry } from './src/shared/cli-entry.mjs';
import { runCli } from './scripts/export-round-events.mjs';
export * from './scripts/export-round-events.mjs';

if (isCliEntry(import.meta.url)) await runCli();
