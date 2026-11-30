import { isCliEntry } from '../../src/shared/cli-entry.mjs';
import { runCli } from '../verify-right-second-meld.mjs';
export * from '../verify-right-second-meld.mjs';

if (isCliEntry(import.meta.url)) await runCli();
