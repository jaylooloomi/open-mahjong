import { isCliEntry } from './src/shared/cli-entry.mjs';
import { runCli } from './scripts/deliver-round-clip.mjs';
export * from './scripts/deliver-round-clip.mjs';

if (isCliEntry(import.meta.url)) await runCli();
