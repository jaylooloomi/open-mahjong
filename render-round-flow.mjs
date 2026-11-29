import { isCliEntry } from './src/shared/cli-entry.mjs';
import { runCli } from './scripts/render-round-flow.mjs';
export * from './scripts/render-round-flow.mjs';

if (isCliEntry(import.meta.url)) await runCli();
