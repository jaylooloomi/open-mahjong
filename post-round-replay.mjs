import { isCliEntry } from './src/shared/cli-entry.mjs';
import { runCli } from './scripts/post-round-replay.mjs';
export * from './scripts/post-round-replay.mjs';

if (isCliEntry(import.meta.url)) await runCli();
