import { isCliEntry } from '../../src/shared/cli-entry.mjs';
import { runCli } from '../verify-top-melds.mjs';
export * from '../verify-top-melds.mjs';

if (isCliEntry(import.meta.url)) await runCli();
