import { isCliEntry } from './src/shared/cli-entry.mjs';
import { runCli } from './scripts/verify-round-clip.mjs';
export * from './scripts/verify-round-clip.mjs';

if (isCliEntry(import.meta.url)) await runCli();
