import { isCliEntry } from '../../src/shared/cli-entry.mjs';
import { runCli } from '../verify-left-second-meld.mjs';
export * from '../verify-left-second-meld.mjs';

if (isCliEntry(import.meta.url)) await runCli();
