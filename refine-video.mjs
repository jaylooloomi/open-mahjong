import { isCliEntry } from './src/shared/cli-entry.mjs';
import { runCli } from './scripts/refine-video.mjs';
export * from './scripts/refine-video.mjs';

if (isCliEntry(import.meta.url)) await runCli();
