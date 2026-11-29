import { isCliEntry } from './src/shared/cli-entry.mjs';
import { runCli } from './scripts/phase2-acceptance.mjs';
export * from './scripts/phase2-acceptance.mjs';

if (isCliEntry(import.meta.url)) await runCli();
