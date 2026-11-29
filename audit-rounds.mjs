import { isCliEntry } from './src/shared/cli-entry.mjs';
import { runCli } from './scripts/audit-rounds.mjs';
export * from './scripts/audit-rounds.mjs';

if (isCliEntry(import.meta.url)) await runCli();
