import { isCliEntry } from './src/shared/cli-entry.mjs';
import { runCli } from './scripts/verify-settlement-deltas.mjs';
export * from './scripts/verify-settlement-deltas.mjs';

if (isCliEntry(import.meta.url)) await runCli();
