import { isCliEntry } from './src/shared/cli-entry.mjs';
import { runCli } from './scripts/verify-delivery.mjs';
export * from './scripts/verify-delivery.mjs';

if (isCliEntry(import.meta.url)) await runCli();
