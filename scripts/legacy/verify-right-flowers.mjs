import { isCliEntry } from '../../src/shared/cli-entry.mjs';
import { runCli } from '../verify-right-flowers.mjs';
export * from '../verify-right-flowers.mjs';

if (isCliEntry(import.meta.url)) await runCli();
