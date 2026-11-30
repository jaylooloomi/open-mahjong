import { isCliEntry } from '../../src/shared/cli-entry.mjs';
import { runCli } from '../export-round-events.mjs';
export * from '../export-round-events.mjs';

if (isCliEntry(import.meta.url)) await runCli();
